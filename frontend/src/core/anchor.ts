import type { TextAnchor } from './types';

interface TextNodeSegment {
  node: Text;
  start: number;
  end: number;
}

export interface RelativeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const CONTEXT_WINDOW_CHARS = 40;

export function collectTextSegments(container: HTMLElement): {
  segments: TextNodeSegment[];
  fullText: string;
} {
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent && parent.closest('[data-anchor-ignore="true"]')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const segments: TextNodeSegment[] = [];
  let offset = 0;
  let current = walker.nextNode();

  while (current) {
    const textNode = current as Text;
    const value = textNode.nodeValue ?? '';
    if (value.length > 0) {
      segments.push({
        node: textNode,
        start: offset,
        end: offset + value.length,
      });
      offset += value.length;
    }
    current = walker.nextNode();
  }

  return {
    segments,
    fullText: segments.map((s) => s.node.nodeValue ?? '').join(''),
  };
}

function getBoundaryOffset(
  container: HTMLElement,
  segments: TextNodeSegment[],
  boundaryNode: Node,
  boundaryOffset: number,
): number | null {
  if (boundaryNode.nodeType === Node.TEXT_NODE) {
    for (const seg of segments) {
      if (seg.node === boundaryNode) {
        return seg.start + Math.max(0, Math.min(boundaryOffset, seg.end - seg.start));
      }
    }
    // Fall through to element-boundary measurement for empty/unindexed text nodes inside container
  }

  // Element boundary (e.g., triple-click across block boundaries): sum only indexed segments
  // before the boundary so UI chrome marked [data-anchor-ignore="true"] never shifts offsets.
  if (!container.contains(boundaryNode)) {
    return null;
  }
  const doc = container.ownerDocument;
  const boundaryRange = doc.createRange();
  boundaryRange.setStart(boundaryNode, boundaryOffset);
  boundaryRange.collapse(true);

  if (typeof boundaryRange.comparePoint === 'function') {
    let offset = 0;
    for (const seg of segments) {
      const len = seg.end - seg.start;
      const endCmp = boundaryRange.comparePoint(seg.node, len);
      if (endCmp <= 0) {
        offset = seg.end;
      } else {
        break;
      }
    }
    return offset;
  }

  const measureRange = doc.createRange();
  measureRange.setStart(container, 0);
  measureRange.setEnd(boundaryNode, boundaryOffset);
  return measureRange.toString().length;
}

/**
 * Captures a W3C-style TextAnchor from a DOM Range within a finalized assistant message R_k.
 */
export function captureTextAnchor(container: HTMLElement, range: Range): TextAnchor | null {
  if (range.collapsed) {
    return null;
  }
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }

  const { segments, fullText } = collectTextSegments(container);
  if (!fullText) {
    return null;
  }

  const rawStart = getBoundaryOffset(container, segments, range.startContainer, range.startOffset);
  const rawEnd = getBoundaryOffset(container, segments, range.endContainer, range.endOffset);
  if (rawStart === null || rawEnd === null || rawEnd <= rawStart) {
    return null;
  }

  let textStart = rawStart;
  let textEnd = rawEnd;
  let quote = fullText.slice(textStart, textEnd);

  // Trim outer whitespace while keeping [textStart, textEnd) exact against fullText
  const leadingWs = quote.length - quote.trimStart().length;
  const trailingWs = quote.length - quote.trimEnd().length;
  textStart += leadingWs;
  textEnd -= trailingWs;
  quote = fullText.slice(textStart, textEnd);

  if (!quote) {
    return null;
  }

  const prefix = fullText.slice(Math.max(0, textStart - CONTEXT_WINDOW_CHARS), textStart);
  const suffix = fullText.slice(textEnd, Math.min(fullText.length, textEnd + CONTEXT_WINDOW_CHARS));

  return {
    quote,
    prefix,
    suffix,
    textStart,
    textEnd,
  };
}

function buildRangeFromOffsets(
  doc: Document,
  segments: TextNodeSegment[],
  textStart: number,
  textEnd: number,
): Range | null {
  if (textEnd <= textStart || segments.length === 0) {
    return null;
  }

  let startSeg: TextNodeSegment | null = null;
  let endSeg: TextNodeSegment | null = null;

  for (const seg of segments) {
    if (!startSeg && textStart >= seg.start && textStart < seg.end) {
      startSeg = seg;
    }
    if (textEnd > seg.start && textEnd <= seg.end) {
      endSeg = seg;
      break;
    }
  }

  if (!startSeg || !endSeg) {
    return null;
  }

  const range = doc.createRange();
  range.setStart(startSeg.node, textStart - startSeg.start);
  range.setEnd(endSeg.node, textEnd - endSeg.start);
  return range;
}

function scoreContextMatch(
  fullText: string,
  candidateStart: number,
  anchor: TextAnchor,
): number {
  let score = 0;
  const candidateEnd = candidateStart + anchor.quote.length;

  if (anchor.prefix) {
    const actualPrefix = fullText.slice(
      Math.max(0, candidateStart - anchor.prefix.length),
      candidateStart,
    );
    let i = actualPrefix.length - 1;
    let j = anchor.prefix.length - 1;
    while (i >= 0 && j >= 0 && actualPrefix[i] === anchor.prefix[j]) {
      score += 2;
      i -= 1;
      j -= 1;
    }
  }

  if (anchor.suffix) {
    const actualSuffix = fullText.slice(candidateEnd, candidateEnd + anchor.suffix.length);
    let i = 0;
    while (i < actualSuffix.length && i < anchor.suffix.length && actualSuffix[i] === anchor.suffix[i]) {
      score += 2;
      i += 1;
    }
  }

  // Tie-break by proximity to original textStart
  const distancePenalty = Math.abs(candidateStart - anchor.textStart) * 0.001;
  return score - distancePenalty;
}

/**
 * Re-anchors a stored TextAnchor back to a live DOM Range without mutating DOM content.
 * Primary: exact [textStart, textEnd) verified against quote.
 * Fallback: prefix + quote + suffix match, then scored quote occurrences.
 */
export function resolveAnchorToRange(container: HTMLElement, anchor: TextAnchor): Range | null {
  if (!anchor.quote) {
    return null;
  }

  const { segments, fullText } = collectTextSegments(container);
  if (!fullText) {
    return null;
  }

  // Primary: exact offset verified against quote
  if (
    anchor.textStart >= 0 &&
    anchor.textEnd <= fullText.length &&
    anchor.textEnd > anchor.textStart &&
    fullText.slice(anchor.textStart, anchor.textEnd) === anchor.quote
  ) {
    return buildRangeFromOffsets(container.ownerDocument, segments, anchor.textStart, anchor.textEnd);
  }

  // Fallback 1: exact prefix + quote + suffix match
  const combined = `${anchor.prefix}${anchor.quote}${anchor.suffix}`;
  if (combined.length > anchor.quote.length) {
    const combinedIdx = fullText.indexOf(combined);
    if (combinedIdx >= 0) {
      const start = combinedIdx + anchor.prefix.length;
      const end = start + anchor.quote.length;
      return buildRangeFromOffsets(container.ownerDocument, segments, start, end);
    }
  }

  // Fallback 2: best-scoring quote occurrence
  let bestStart = -1;
  let bestScore = -Infinity;
  let searchFrom = 0;
  while (searchFrom <= fullText.length - anchor.quote.length) {
    const found = fullText.indexOf(anchor.quote, searchFrom);
    if (found < 0) break;
    const score = scoreContextMatch(fullText, found, anchor);
    if (score > bestScore) {
      bestScore = score;
      bestStart = found;
    }
    searchFrom = found + 1;
  }

  if (bestStart >= 0) {
    return buildRangeFromOffsets(
      container.ownerDocument,
      segments,
      bestStart,
      bestStart + anchor.quote.length,
    );
  }

  return null;
}

export function supportsCustomHighlights(): boolean {
  if (typeof window === 'undefined') return false;
  const cssObj = (window as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS;
  const highlightCtor = (window as unknown as { Highlight?: unknown }).Highlight;
  return Boolean(cssObj?.highlights && typeof highlightCtor === 'function');
}

export function computeOverlayRects(container: HTMLElement, range: Range): RelativeRect[] {
  if (typeof range.getClientRects !== 'function') {
    return [];
  }
  const containerRect = container.getBoundingClientRect();
  const clientRects = Array.from(range.getClientRects());
  return clientRects
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({
      left: r.left - containerRect.left,
      top: r.top - containerRect.top,
      width: r.width,
      height: r.height,
    }));
}
