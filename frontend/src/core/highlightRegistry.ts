import { supportsCustomHighlights } from './anchor';

export type HighlightBucket = 'open' | 'draft' | 'resolved' | 'merged' | 'focused';

const CSS_HIGHLIGHT_NAMES: Record<HighlightBucket, string> = {
  open: 'margin-open',
  draft: 'margin-draft',
  resolved: 'margin-resolved',
  merged: 'margin-merged',
  focused: 'margin-focused',
};

const rangesByNode = new Map<string, Record<HighlightBucket, Range[]>>();

function syncCssHighlights(): void {
  if (!supportsCustomHighlights()) return;
  const cssObj = (window as unknown as {
    CSS: { highlights: Map<string, unknown> };
    Highlight: new (...ranges: Range[]) => unknown;
  });

  const aggregated: Record<HighlightBucket, Range[]> = {
    open: [],
    draft: [],
    resolved: [],
    merged: [],
    focused: [],
  };

  for (const buckets of rangesByNode.values()) {
    aggregated.open.push(...buckets.open);
    aggregated.draft.push(...buckets.draft);
    aggregated.resolved.push(...buckets.resolved);
    aggregated.merged.push(...buckets.merged);
    aggregated.focused.push(...buckets.focused);
  }

  (Object.keys(CSS_HIGHLIGHT_NAMES) as HighlightBucket[]).forEach((bucket) => {
    const name = CSS_HIGHLIGHT_NAMES[bucket];
    const ranges = aggregated[bucket];
    if (ranges.length > 0) {
      cssObj.CSS.highlights.set(name, new cssObj.Highlight(...ranges));
    } else {
      cssObj.CSS.highlights.delete(name);
    }
  });
}

export function registerNodeHighlights(
  nodeId: string,
  buckets: Record<HighlightBucket, Range[]>,
): void {
  rangesByNode.set(nodeId, buckets);
  syncCssHighlights();
}

export function unregisterNodeHighlights(nodeId: string): void {
  rangesByNode.delete(nodeId);
  syncCssHighlights();
}
