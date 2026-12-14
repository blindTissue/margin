import { isValidElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import {
  captureTextAnchor,
  computeOverlayRects,
  resolveAnchorToRange,
  supportsCustomHighlights,
  type RelativeRect,
} from '../core/anchor';
import {
  registerNodeHighlights,
  unregisterNodeHighlights,
  type HighlightBucket,
} from '../core/highlightRegistry';
import type { BranchId, SideBranchMeta, TextAnchor } from '../core/types';

export interface AnchorHighlightItem {
  branchId: BranchId;
  anchor: TextAnchor;
  status: SideBranchMeta['status'] | 'draft';
}

interface MarkdownMessageProps {
  nodeId: string;
  content: string;
  canHighlight: boolean;
  anchors?: AnchorHighlightItem[];
  focusedBranchId?: BranchId | null;
  hoveredBranchId?: BranchId | null;
  onSelectAnchor?: (payload: {
    anchorNodeId: string;
    anchor: TextAnchor;
    clientRect: { left: number; top: number; right: number; bottom: number };
  }) => void;
  onFocusBranch?: (branchId: BranchId) => void;
  onHoverBranch?: (branchId: BranchId | null) => void;
}

interface FallbackRectItem {
  branchId: BranchId;
  bucket: HighlightBucket;
  rects: RelativeRect[];
}

const EMPTY_ANCHORS: AnchorHighlightItem[] = [];

function extractPlainText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractPlainText).join('');
  }
  if (isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractPlainText(node.props.children);
  }
  return '';
}

function CodeBlockPre({
  children,
  ...props
}: React.ComponentPropsWithoutRef<'pre'>) {
  const [copied, setCopied] = useState(false);

  let language = '';
  if (isValidElement<{ className?: string }>(children)) {
    const cls = children.props.className ?? '';
    const match = cls.match(/language-([a-zA-Z0-9_+-]+)/);
    if (match) {
      language = match[1];
    }
  }

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const raw = extractPlainText(children).replace(/\n$/, '');
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors in restricted environments
    }
  };

  return (
    <div className="code-block-shell">
      <div className="code-block-header" data-anchor-ignore="true">
        <span className="code-block-lang">{language || 'code'}</span>
        <button
          type="button"
          className="code-block-copy-btn"
          onClick={(e) => void handleCopy(e)}
          aria-label="Copy code block"
          title="Copy code"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre {...props}>{children}</pre>
    </div>
  );
}

const MARKDOWN_COMPONENTS = {
  pre: CodeBlockPre,
};

export function MarkdownMessage({
  nodeId,
  content,
  canHighlight,
  anchors = EMPTY_ANCHORS,
  focusedBranchId = null,
  hoveredBranchId = null,
  onSelectAnchor,
  onFocusBranch,
  onHoverBranch,
}: MarkdownMessageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const resolvedRangesRef = useRef<Array<{ branchId: BranchId; range: Range }>>([]);
  const [fallbackOverlays, setFallbackOverlays] = useState<FallbackRectItem[]>([]);
  const [layoutTick, setLayoutTick] = useState(0);

  const hasCustomHighlights = useMemo(() => supportsCustomHighlights(), []);
  const anchorsKey = useMemo(
    () =>
      anchors
        .map((a) => `${a.branchId}:${a.status}:${a.anchor.textStart}-${a.anchor.textEnd}`)
        .join('|'),
    [anchors],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setLayoutTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || anchors.length === 0) {
      resolvedRangesRef.current = [];
      unregisterNodeHighlights(nodeId);
      setFallbackOverlays((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const buckets: Record<HighlightBucket, Range[]> = {
      open: [],
      draft: [],
      resolved: [],
      merged: [],
      focused: [],
    };
    const resolvedList: Array<{ branchId: BranchId; range: Range }> = [];
    const fallbackItems: FallbackRectItem[] = [];

    for (const item of anchors) {
      const range = resolveAnchorToRange(container, item.anchor);
      if (!range) continue;
      resolvedList.push({ branchId: item.branchId, range });

      const isEmphasized =
        item.branchId === focusedBranchId || item.branchId === hoveredBranchId;

      let bucket: HighlightBucket = 'open';
      if (isEmphasized) {
        bucket = 'focused';
      } else if (item.status === 'draft') {
        bucket = 'draft';
      } else if (item.status === 'resolved') {
        bucket = 'resolved';
      } else if (item.status === 'merged' || item.status === 'promoted') {
        bucket = 'merged';
      }
      buckets[bucket].push(range);

      if (!hasCustomHighlights) {
        fallbackItems.push({
          branchId: item.branchId,
          bucket,
          rects: computeOverlayRects(container, range),
        });
      }
    }

    resolvedRangesRef.current = resolvedList;
    if (hasCustomHighlights) {
      registerNodeHighlights(nodeId, buckets);
      setFallbackOverlays((prev) => (prev.length === 0 ? prev : []));
    } else {
      setFallbackOverlays((prev) => {
        const nextJson = JSON.stringify(fallbackItems);
        const prevJson = JSON.stringify(prev);
        return nextJson === prevJson ? prev : fallbackItems;
      });
    }

    return () => {
      unregisterNodeHighlights(nodeId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    nodeId,
    content,
    anchorsKey,
    focusedBranchId,
    hoveredBranchId,
    hasCustomHighlights,
    layoutTick,
  ]);

  const hitTestBranch = useCallback((clientX: number, clientY: number): BranchId | null => {
    // Check in reverse order so more recent/top highlights win if overlapping
    for (let i = resolvedRangesRef.current.length - 1; i >= 0; i -= 1) {
      const { branchId, range } = resolvedRangesRef.current[i];
      if (typeof range.getClientRects !== 'function') continue;
      const rects = range.getClientRects();
      for (const rect of Array.from(rects)) {
        if (
          clientX >= rect.left - 1 &&
          clientX <= rect.right + 1 &&
          clientY >= rect.top - 1 &&
          clientY <= rect.bottom + 1
        ) {
          return branchId;
        }
      }
    }
    return null;
  }, []);

  const handleMouseUp = useCallback(() => {
    if (!canHighlight || !onSelectAnchor) return;
    const container = containerRef.current;
    if (!container) return;

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;

    const range = sel.getRangeAt(0);
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
      return;
    }

    const anchor = captureTextAnchor(container, range);
    if (!anchor) return;

    const rawRects =
      typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
    const validRects = rawRects.filter((r) => r.width > 0 && r.height > 0);
    const boundingRect = range.getBoundingClientRect();
    const topRect =
      validRects.length > 0
        ? validRects.reduce((min, r) => (r.top < min.top ? r : min), validRects[0])
        : boundingRect;
    onSelectAnchor({
      anchorNodeId: nodeId,
      anchor,
      clientRect: {
        left: topRect.left,
        top: topRect.top,
        right: topRect.right,
        bottom: topRect.bottom,
      },
    });
  }, [canHighlight, nodeId, onSelectAnchor]);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!onFocusBranch || anchors.length === 0) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return; // User is selecting text, not clicking a highlight
      const hit = hitTestBranch(e.clientX, e.clientY);
      if (hit) {
        onFocusBranch(hit);
      }
    },
    [anchors.length, hitTestBranch, onFocusBranch],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!onHoverBranch || anchors.length === 0) return;
      const hit = hitTestBranch(e.clientX, e.clientY);
      if (hit !== hoveredBranchId) {
        onHoverBranch(hit);
      }
    },
    [anchors.length, hitTestBranch, hoveredBranchId, onHoverBranch],
  );

  const handleMouseLeave = useCallback(() => {
    if (onHoverBranch && hoveredBranchId) {
      onHoverBranch(null);
    }
  }, [hoveredBranchId, onHoverBranch]);

  return (
    <div
      ref={containerRef}
      className={`markdown-body ${canHighlight ? 'markdown-body--annotatable' : ''}`}
      onMouseUp={handleMouseUp}
      onClick={handleClick}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      data-node-id={nodeId}
    >
      {!hasCustomHighlights && fallbackOverlays.length > 0 && (
        <div className="fallback-highlight-layer" aria-hidden="true">
          {fallbackOverlays.map((item) =>
            item.rects.map((rect, idx) => (
              <span
                key={`${item.branchId}-${idx}`}
                className={`fallback-highlight-rect fallback-highlight-rect--${item.bucket}`}
                style={{
                  left: `${rect.left}px`,
                  top: `${rect.top}px`,
                  width: `${rect.width}px`,
                  height: `${rect.height}px`,
                }}
              />
            )),
          )}
        </div>
      )}

      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
