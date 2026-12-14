import { describe, expect, it } from 'vitest';
import { captureTextAnchor, collectTextSegments, resolveAnchorToRange } from '../anchor';

describe('W3C TextAnchor Capture & Non-Mutating Range Re-Anchoring', () => {
  it('captures quote, prefix, suffix, and exact offsets across inline Markdown elements', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<p>Traditional UIs mutate <strong>flat arrays</strong>, whereas <code>margin-chat</code> keeps <em>every finalized R_k</em> immutable forever.</p>';
    document.body.appendChild(container);

    const { segments, fullText } = collectTextSegments(container);
    expect(fullText).toContain('margin-chat keeps every finalized R_k immutable');

    // Select across <code>margin-chat</code> and plain text + <em>every</em>
    const codeText = segments.find((s) => s.node.nodeValue === 'margin-chat')!.node;
    const emText = segments.find((s) => s.node.nodeValue === 'every finalized R_k')!.node;

    const range = document.createRange();
    range.setStart(codeText, 0);
    range.setEnd(emText, 'every finalized'.length);

    const anchor = captureTextAnchor(container, range);
    expect(anchor).not.toBeNull();
    expect(anchor!.quote).toBe('margin-chat keeps every finalized');
    expect(fullText.slice(anchor!.textStart, anchor!.textEnd)).toBe(anchor!.quote);
    expect(anchor!.prefix.endsWith('whereas ')).toBe(true);
    expect(anchor!.suffix.startsWith(' R_k immutable')).toBe(true);

    // Re-anchor back to DOM Range without mutating DOM
    const htmlBefore = container.innerHTML;
    const resolved = resolveAnchorToRange(container, anchor!);
    expect(resolved).not.toBeNull();
    expect(resolved!.toString()).toBe('margin-chat keeps every finalized');
    expect(container.innerHTML).toBe(htmlBefore);

    container.remove();
  });

  it('supports overlapping highlights and context-based fallback re-anchoring', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<p>Prefix cache hits improve TTFT. Prefix cache hits also improve throughput.</p>';
    document.body.appendChild(container);

    const textNode = container.querySelector('p')!.firstChild as Text;

    // Highlight 1: second occurrence of "Prefix cache hits"
    const secondIdx = textNode.nodeValue!.lastIndexOf('Prefix cache hits');
    const r1 = document.createRange();
    r1.setStart(textNode, secondIdx);
    r1.setEnd(textNode, secondIdx + 'Prefix cache hits'.length);
    const anchor1 = captureTextAnchor(container, r1)!;

    // Highlight 2 overlapping with Highlight 1: "cache hits also improve"
    const overlapIdx = textNode.nodeValue!.indexOf('cache hits also improve');
    const r2 = document.createRange();
    r2.setStart(textNode, overlapIdx);
    r2.setEnd(textNode, overlapIdx + 'cache hits also improve'.length);
    const anchor2 = captureTextAnchor(container, r2)!;

    // Both overlapping ranges resolve cleanly without mutating DOM
    const resolved1 = resolveAnchorToRange(container, anchor1)!;
    const resolved2 = resolveAnchorToRange(container, anchor2)!;
    expect(resolved1.toString()).toBe('Prefix cache hits');
    expect(resolved2.toString()).toBe('cache hits also improve');

    // Simulate shifted offsets to verify prefix/suffix fallback finds the SECOND occurrence, not the first
    const shiftedAnchor = {
      ...anchor1,
      textStart: 0,
      textEnd: 5, // wrong offsets forcing fallback
    };
    const fallbackRange = resolveAnchorToRange(container, shiftedAnchor)!;
    expect(fallbackRange.toString()).toBe('Prefix cache hits');
    expect(fallbackRange.startOffset).toBe(secondIdx);

    container.remove();
  });

  it('ignores UI chrome inside [data-anchor-ignore="true"] so code block headers never shift anchor offsets', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<p>Before code block.</p>' +
      '<div class="code-block-shell">' +
      '<div class="code-block-header" data-anchor-ignore="true"><span>ts</span><button>Copy</button></div>' +
      '<pre><code>const x = 42;</code></pre>' +
      '</div>' +
      '<p>After code block target phrase.</p>';
    document.body.appendChild(container);

    const { segments, fullText } = collectTextSegments(container);
    expect(fullText).toBe('Before code block.const x = 42;After code block target phrase.');
    expect(fullText).not.toContain('Copy');

    const afterText = segments.find((s) => s.node.nodeValue?.includes('target phrase'))!.node;
    const idx = afterText.nodeValue!.indexOf('target phrase');
    const range = document.createRange();
    range.setStart(afterText, idx);
    range.setEnd(afterText, idx + 'target phrase'.length);

    const anchor = captureTextAnchor(container, range)!;
    expect(anchor.quote).toBe('target phrase');
    expect(fullText.slice(anchor.textStart, anchor.textEnd)).toBe('target phrase');

    const resolved = resolveAnchorToRange(container, anchor)!;
    expect(resolved.toString()).toBe('target phrase');

    container.remove();
  });
});
