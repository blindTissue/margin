import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Globe,
  ImagePlus,
  MessageSquareQuote,
  Send,
  X,
} from 'lucide-react';
import {
  MAX_IMAGES_PER_MESSAGE,
  extractImageFilesFromDataTransfer,
  processImageFile,
} from '../core/images';
import type {
  BranchId,
  ConversationTree,
  ImageAttachment,
  NodeId,
  ReasoningEffort,
  SideBranchMeta,
  TextAnchor,
  TurnTelemetry,
} from '../core/types';
import type { MergePreviewResult } from '../hooks/useConversations';
import { SideBranchCard } from './SideBranchCard';

export interface DraftCommentState {
  id: string;
  anchorNodeId: NodeId;
  anchor: TextAnchor;
  initialTop?: number;
  createdAt?: number;
}

export interface RailLayoutInput {
  key: string;
  desiredTop: number;
  height: number;
}

export interface RailLayoutResult {
  tops: Record<string, number>;
  totalHeight: number;
}

const RAIL_CARD_GAP = 12;
const DEFAULT_CARD_HEIGHT = 180;

/**
 * Computes non-overlapping absolute vertical `top` offsets for margin cards so each
 * card aligns directly beside its highlighted text span. When a card is focused, it
 * stays pinned to its highlight's vertical position (clamped so earlier cards never
 * clip above y=0) while neighboring cards gently shift only as much as needed.
 */
export function computeRailLayout(
  items: RailLayoutInput[],
  focusedKey: string | null,
  gap: number = RAIL_CARD_GAP,
): RailLayoutResult {
  if (items.length === 0) {
    return { tops: {}, totalHeight: 0 };
  }

  const positions: number[] = new Array(items.length).fill(0);
  const focusedIdx = focusedKey ? items.findIndex((item) => item.key === focusedKey) : -1;

  if (focusedIdx >= 0) {
    let minSpaceAbove = 0;
    for (let i = 0; i < focusedIdx; i += 1) {
      minSpaceAbove += items[i].height + gap;
    }

    positions[focusedIdx] = Math.max(minSpaceAbove, Math.max(0, items[focusedIdx].desiredTop));

    for (let i = focusedIdx - 1; i >= 0; i -= 1) {
      const maxTop = positions[i + 1] - items[i].height - gap;
      positions[i] = Math.min(Math.max(0, items[i].desiredTop), maxTop);
    }

    for (let i = focusedIdx + 1; i < items.length; i += 1) {
      const minTop = positions[i - 1] + items[i - 1].height + gap;
      positions[i] = Math.max(Math.max(0, items[i].desiredTop), minTop);
    }
  } else {
    let cursor = 0;
    for (let i = 0; i < items.length; i += 1) {
      const top = Math.max(cursor, Math.max(0, items[i].desiredTop));
      positions[i] = top;
      cursor = top + items[i].height + gap;
    }
  }

  const tops: Record<string, number> = {};
  for (let i = 0; i < items.length; i += 1) {
    tops[items[i].key] = positions[i];
  }
  const lastIdx = items.length - 1;
  const totalHeight = positions[lastIdx] + items[lastIdx].height;
  return { tops, totalHeight };
}

interface DraftCommentCardProps {
  draft: DraftCommentState;
  anchorStatus: 'streaming' | 'final' | 'stopped' | 'error';
  focused: boolean;
  hovered: boolean;
  mainReasoningEffort: ReasoningEffort;
  mainWebSearch?: boolean;
  onFocus: (draftId: string) => void;
  onHover: (draftId: string | null) => void;
  onSubmit: (
    draftId: string,
    anchorNodeId: NodeId,
    anchor: TextAnchor,
    question: string,
    effort: ReasoningEffort,
    images?: ImageAttachment[],
    webSearch?: boolean,
  ) => Promise<void>;
  onCancel: (draftId: string) => void;
  onPreviewImage?: (img: ImageAttachment) => void;
}

interface QueuedDraftSubmission {
  question: string;
  effort: ReasoningEffort;
  images?: ImageAttachment[];
  webSearch?: boolean;
}

function DraftCommentCard({
  draft,
  anchorStatus,
  focused,
  hovered,
  mainReasoningEffort,
  mainWebSearch = false,
  onFocus,
  onHover,
  onSubmit,
  onCancel,
  onPreviewImage,
}: DraftCommentCardProps) {
  const [question, setQuestion] = useState('');
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [effort, setEffort] = useState<ReasoningEffort>(mainReasoningEffort);
  const [webSearch, setWebSearch] = useState<boolean>(mainWebSearch);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [queued, setQueued] = useState<QueuedDraftSubmission | null>(null);
  const dispatchedRef = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isAnchorStreaming = anchorStatus === 'streaming';
  const canDispatchNow = anchorStatus === 'final' || anchorStatus === 'stopped';

  useEffect(() => {
    const timer = setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, 20);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!focused || collapsed || queued) return;
    if (formRef.current && !formRef.current.contains(document.activeElement)) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [focused, collapsed, queued]);

  // Auto-dispatch queued side question as soon as the parent assistant turn finishes streaming
  useEffect(() => {
    if (!queued || !canDispatchNow || dispatchedRef.current) return;
    dispatchedRef.current = true;
    void onSubmit(
      draft.id,
      draft.anchorNodeId,
      draft.anchor,
      queued.question,
      queued.effort,
      queued.images,
      queued.webSearch,
    );
  }, [queued, canDispatchNow, draft.id, draft.anchorNodeId, draft.anchor, onSubmit]);

  const appendFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachError(null);
    const remaining = Math.max(0, MAX_IMAGES_PER_MESSAGE - images.length);
    if (remaining === 0) {
      setAttachError(`Up to ${MAX_IMAGES_PER_MESSAGE} images per message.`);
      return;
    }
    const slice = files.slice(0, remaining);
    try {
      const processed = await Promise.all(slice.map((f) => processImageFile(f)));
      setImages((prev) => [...prev, ...processed].slice(0, MAX_IMAGES_PER_MESSAGE));
    } catch {
      setAttachError('Could not read the selected image file.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q && images.length === 0) return;
    const imgs = images.length > 0 ? images : undefined;
    if (isAnchorStreaming) {
      setQueued({ question: q, effort, images: imgs, webSearch });
      return;
    }
    if (!canDispatchNow) return;
    setQuestion('');
    setImages([]);
    await onSubmit(draft.id, draft.anchorNodeId, draft.anchor, q, effort, imgs, webSearch);
  };

  if (collapsed) {
    return (
      <div
        className={`margin-card margin-card--collapsed margin-card--draft ${focused ? 'margin-card--draft-focused' : ''} ${hovered ? 'margin-card--hovered' : ''}`}
        data-draft-id={draft.id}
        onClick={() => {
          setCollapsed(false);
          onFocus(draft.id);
        }}
        onMouseEnter={() => onHover(draft.id)}
        onMouseLeave={() => onHover(null)}
        title="Click to expand draft comment"
      >
        <div className="margin-card-collapsed-row">
          <span className={`branch-badge ${queued ? 'branch-badge--queued' : 'branch-badge--draft'}`}>
            {queued ? 'Queued' : 'Draft'}
          </span>
          <span className="margin-quote-inline" title={draft.anchor.quote}>
            “{draft.anchor.quote}”
          </span>
          <ChevronDown size={14} />
        </div>
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      className={`margin-card margin-card--draft ${focused ? 'margin-card--draft-focused' : ''} ${hovered ? 'margin-card--hovered' : ''} ${isDraggingImage ? 'margin-card--dragging' : ''}`}
      data-draft-id={draft.id}
      onClick={() => onFocus(draft.id)}
      onMouseEnter={() => onHover(draft.id)}
      onMouseLeave={() => onHover(null)}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setIsDraggingImage(true);
        }
      }}
      onDragLeave={() => setIsDraggingImage(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingImage(false);
        const files = extractImageFilesFromDataTransfer(e.dataTransfer);
        void appendFiles(files);
      }}
      onSubmit={(e) => void handleSubmit(e)}
    >
      <div className="margin-card-header">
        <div className="margin-quote-pill" title={draft.anchor.quote}>
          “{draft.anchor.quote}”
        </div>
        <div className="margin-card-header-right">
          <span className={`branch-badge ${queued ? 'branch-badge--queued' : 'branch-badge--draft'}`}>
            {queued ? 'Queued' : 'Draft'}
          </span>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed(true);
            }}
            title="Collapse draft comment"
            aria-label="Collapse draft comment"
          >
            <ChevronUp size={13} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            onClick={(e) => {
              e.stopPropagation();
              onCancel(draft.id);
            }}
            aria-label="Cancel draft comment"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {queued ? (
        <div className="draft-queued-box">
          <div className="draft-queued-status">
            <Clock size={12} />
            <span>Queued — sends automatically once the reply finishes streaming</span>
          </div>
          {queued.question && <div className="draft-queued-preview">{queued.question}</div>}
          {queued.images && queued.images.length > 0 && (
            <div className="composer-attachments composer-attachments--compact">
              {queued.images.map((img) => (
                <div key={img.id} className="attachment-thumb">
                  <button
                    type="button"
                    className="attachment-thumb-preview"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPreviewImage?.(img);
                    }}
                    title={`Preview ${img.name}`}
                  >
                    <img src={img.dataUrl} alt={img.name} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="draft-actions">
            <button
              type="button"
              className="pill-btn pill-btn--xs"
              onClick={(e) => {
                e.stopPropagation();
                setQueued(null);
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className="pill-btn pill-btn--xs"
              onClick={(e) => {
                e.stopPropagation();
                onCancel(draft.id);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          {isAnchorStreaming && (
            <div className="draft-streaming-note">
              <span className="pulse-dot" />
              <span>Reply still streaming — draft now or queue to send when finished.</span>
            </div>
          )}

          <textarea
            ref={inputRef}
            className="draft-textarea"
            rows={3}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onFocus={() => onFocus(draft.id)}
            onPaste={(e) => {
              const files = extractImageFilesFromDataTransfer(e.clipboardData);
              if (files.length > 0) {
                e.preventDefault();
                void appendFiles(files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                e.preventDefault();
                void handleSubmit(e);
              } else if (e.key === 'Escape') {
                onCancel(draft.id);
              }
            }}
            placeholder="Ask a side question (paste, drop, or attach images)…"
          />

          {images.length > 0 && (
            <div className="composer-attachments composer-attachments--compact">
              {images.map((img) => (
                <div key={img.id} className="attachment-thumb">
                  <button
                    type="button"
                    className="attachment-thumb-preview"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPreviewImage?.(img);
                    }}
                    title={`Preview ${img.name}`}
                  >
                    <img src={img.dataUrl} alt={img.name} />
                  </button>
                  <button
                    type="button"
                    className="attachment-remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      setImages((prev) => prev.filter((item) => item.id !== img.id));
                    }}
                    aria-label={`Remove ${img.name}`}
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {attachError && <div className="card-error">{attachError}</div>}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="sr-only-input"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              void appendFiles(files);
            }}
          />

          <div className="side-composer-bar">
            <div className="side-composer-controls">
              <button
                type="button"
                className="pill-btn pill-btn--xs"
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                disabled={images.length >= MAX_IMAGES_PER_MESSAGE}
                title="Attach image (or paste / drag-and-drop)"
                aria-label="Attach image to draft comment"
              >
                <ImagePlus size={13} />
                <span>Image{images.length > 0 ? ` (${images.length})` : ''}</span>
              </button>
              <button
                type="button"
                className={`pill-btn pill-btn--xs ${webSearch ? 'pill-btn--web-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setWebSearch((prev) => !prev);
                }}
                aria-pressed={webSearch}
                title="Enable autonomous web search & page reading for this side question (inherits main thread setting by default)"
              >
                <Globe size={12} />
                <span>Web{webSearch ? ': On' : ''}</span>
              </button>
              <label className="effort-select-wrap" onClick={(e) => e.stopPropagation()}>
                <span>Reasoning:</span>
                <select
                  value={effort}
                  onChange={(e) => setEffort(e.target.value as ReasoningEffort)}
                  aria-label="Draft comment reasoning effort"
                >
                  <option value="off">off</option>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                </select>
              </label>
            </div>
            <div className="draft-actions">
              <button
                type="button"
                className="pill-btn pill-btn--xs"
                onClick={(e) => {
                  e.stopPropagation();
                  onCancel(draft.id);
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary btn-sm"
                disabled={!question.trim() && images.length === 0}
                title={
                  isAnchorStreaming
                    ? 'Queue this side question to send automatically when the reply finishes'
                    : 'Send side question'
                }
              >
                {isAnchorStreaming ? <Clock size={11} /> : <Send size={11} />}
                <span>{isAnchorStreaming ? 'Queue' : 'Comment'}</span>
              </button>
            </div>
          </div>
        </>
      )}
    </form>
  );
}

interface MarginRailProps {
  tree: ConversationTree;
  visibleBranches: SideBranchMeta[];
  anchorTops: Record<string, number>;
  draftComments: DraftCommentState[];
  focusedBranchId: BranchId | null;
  hoveredBranchId: BranchId | null;
  mainReasoningEffort: ReasoningEffort;
  mainWebSearch?: boolean;
  railRef?: React.Ref<HTMLDivElement>;
  isBranchStreaming: (branchKey: 'main' | BranchId) => boolean;
  onSubmitDraft: (
    draftId: string,
    anchorNodeId: NodeId,
    anchor: TextAnchor,
    question: string,
    effort: ReasoningEffort,
    images?: ImageAttachment[],
    webSearch?: boolean,
  ) => Promise<void>;
  onCancelDraft: (draftId: string) => void;
  onFocusBranch: (branchId: BranchId) => void;
  onHoverBranch: (branchId: BranchId | null) => void;
  onSendFollowUp: (
    branchId: BranchId,
    text: string,
    effort: ReasoningEffort,
    images?: ImageAttachment[],
    webSearch?: boolean,
  ) => Promise<void>;
  onStopStream: (branchId: BranchId) => void;
  onToggleResolve: (branchId: BranchId) => void;
  onPrepareMerge: (branchId: BranchId) => Promise<MergePreviewResult>;
  onCommitMerge: (params: {
    branchId: BranchId;
    takeaway: string;
    condensed: boolean;
    deltaTokens: number;
    condenseTelemetry?: TurnTelemetry;
  }) => void;
  onPromote: (branchId: BranchId) => void;
  onPreviewImage?: (img: ImageAttachment) => void;
  onComputedTopsChange?: (tops: Record<string, number>) => void;
  revealBranchRequest?: { nonce: number; branchId: BranchId } | null;
  highlightedNodeId?: NodeId | null;
}

type MarginStatusFilter = 'all' | 'open' | 'resolved' | 'merged';

export function MarginRail({
  tree,
  visibleBranches,
  anchorTops,
  draftComments,
  focusedBranchId,
  hoveredBranchId,
  mainReasoningEffort,
  mainWebSearch = false,
  railRef,
  isBranchStreaming,
  onSubmitDraft,
  onCancelDraft,
  onFocusBranch,
  onHoverBranch,
  onSendFollowUp,
  onStopStream,
  onToggleResolve,
  onPrepareMerge,
  onCommitMerge,
  onPromote,
  onPreviewImage,
  onComputedTopsChange,
  revealBranchRequest = null,
  highlightedNodeId = null,
}: MarginRailProps) {
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});
  const [statusFilter, setStatusFilter] = useState<MarginStatusFilter>('all');
  const [collapseControl, setCollapseControl] = useState<{
    version: number;
    collapsed: boolean;
  } | null>(null);

  const openCount =
    visibleBranches.filter((b) => b.status === 'open').length + draftComments.length;
  const resolvedCount = visibleBranches.filter((b) => b.status === 'resolved').length;
  const mergedCount = visibleBranches.filter((b) => b.status === 'merged').length;
  const totalCount = visibleBranches.length + draftComments.length;

  useEffect(() => {
    if (statusFilter === 'resolved' && resolvedCount === 0) setStatusFilter('all');
    if (statusFilter === 'merged' && mergedCount === 0) setStatusFilter('all');
    if (statusFilter === 'open' && openCount === 0 && totalCount > 0) setStatusFilter('all');
  }, [statusFilter, openCount, resolvedCount, mergedCount, totalCount]);

  // Reset status filter when a tree-inspector jump explicitly reveals a filtered-out branch
  useEffect(() => {
    if (!revealBranchRequest || statusFilter === 'all') return;
    const target = visibleBranches.find((b) => b.id === revealBranchRequest.branchId);
    if (target && target.status !== statusFilter) {
      setStatusFilter('all');
    }
  }, [revealBranchRequest, statusFilter, visibleBranches]);

  const filteredBranches = visibleBranches.filter((b) => {
    if (statusFilter === 'all') return true;
    return b.status === statusFilter;
  });
  const filteredDrafts =
    statusFilter === 'all' || statusFilter === 'open' ? draftComments : [];

  const syncCardHeights = useCallback(() => {
    const next: Record<string, number> = {};
    for (const [id, el] of cardRefs.current.entries()) {
      const h = el.offsetHeight;
      if (h > 0) {
        next[id] = h;
      }
    }
    setCardHeights((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[k] === next[k])) {
        return prev;
      }
      return next;
    });
  }, []);

  const itemsSignature = [
    statusFilter,
    ...filteredBranches.map((b) => `${b.id}:${b.status}`),
    ...filteredDrafts.map((d) => d.id),
  ].join('|');

  useLayoutEffect(() => {
    syncCardHeights();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      syncCardHeights();
    });
    for (const el of cardRefs.current.values()) {
      ro.observe(el);
    }
    return () => ro.disconnect();
  }, [itemsSignature, syncCardHeights]);

  useEffect(() => {
    if (!focusedBranchId) return;
    const el = cardRefs.current.get(focusedBranchId);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [focusedBranchId]);

  // Sort cards by exact highlighted span vertical offset, then by textStart within the same R_k
  type RailItem =
    | {
        kind: 'draft';
        key: string;
        draft: DraftCommentState;
        anchorNodeId: NodeId;
        textStart: number;
        createdAt: number;
      }
    | {
        kind: 'branch';
        key: string;
        branch: SideBranchMeta;
        anchorNodeId: NodeId;
        textStart: number;
        createdAt: number;
      };

  const items: RailItem[] = [
    ...filteredBranches.map((branch): RailItem => {
      const opening = tree.nodes[branch.openingNodeId];
      return {
        kind: 'branch',
        key: branch.id,
        branch,
        anchorNodeId: branch.anchorNodeId,
        textStart: opening?.anchor?.textStart ?? 0,
        createdAt: opening?.createdAt ?? 0,
      };
    }),
    ...filteredDrafts.map(
      (draft): RailItem => ({
        kind: 'draft',
        key: draft.id,
        draft,
        anchorNodeId: draft.anchorNodeId,
        textStart: draft.anchor.textStart,
        createdAt: draft.createdAt ?? 0,
      }),
    ),
  ];

  const desiredTopFor = (item: RailItem): number => {
    if (item.key in anchorTops) return anchorTops[item.key];
    if (item.kind === 'draft' && item.draft.initialTop != null) {
      return item.draft.initialTop;
    }
    return anchorTops[item.anchorNodeId] ?? 0;
  };

  items.sort((a, b) => {
    const topA = desiredTopFor(a);
    const topB = desiredTopFor(b);
    if (topA !== topB) return topA - topB;
    if (a.textStart !== b.textStart) return a.textStart - b.textStart;
    return a.createdAt - b.createdAt;
  });

  const { tops: computedTops, totalHeight } = computeRailLayout(
    items.map((item) => ({
      key: item.key,
      desiredTop: desiredTopFor(item),
      height: cardHeights[item.key] ?? DEFAULT_CARD_HEIGHT,
    })),
    focusedBranchId,
    RAIL_CARD_GAP,
  );

  const computedTopsKey = Object.entries(computedTops)
    .map(([k, v]) => `${k}:${v}`)
    .join('|');

  useLayoutEffect(() => {
    onComputedTopsChange?.(computedTops);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computedTopsKey, onComputedTopsChange]);

  const showToolbar = visibleBranches.length > 0;
  const bulkCollapsed = collapseControl?.collapsed ?? false;

  const toggleBulkCollapse = () => {
    setCollapseControl((prev) => ({
      version: (prev?.version ?? 0) + 1,
      collapsed: !(prev?.collapsed ?? false),
    }));
  };

  return (
    <aside className="margin-rail-wrap" aria-label="Margin comments">
      {showToolbar && (
        <div className="margin-rail-toolbar">
          <div className="margin-filter-group" role="tablist" aria-label="Filter margin notes">
            <button
              type="button"
              role="tab"
              aria-selected={statusFilter === 'all'}
              className={`margin-filter-btn ${statusFilter === 'all' ? 'margin-filter-btn--active' : ''}`}
              onClick={() => setStatusFilter('all')}
            >
              All ({totalCount})
            </button>
            {openCount > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'open'}
                className={`margin-filter-btn ${statusFilter === 'open' ? 'margin-filter-btn--active' : ''}`}
                onClick={() => setStatusFilter('open')}
              >
                Open ({openCount})
              </button>
            )}
            {resolvedCount > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'resolved'}
                className={`margin-filter-btn ${statusFilter === 'resolved' ? 'margin-filter-btn--active' : ''}`}
                onClick={() => setStatusFilter('resolved')}
              >
                Resolved ({resolvedCount})
              </button>
            )}
            {mergedCount > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'merged'}
                className={`margin-filter-btn ${statusFilter === 'merged' ? 'margin-filter-btn--active' : ''}`}
                onClick={() => setStatusFilter('merged')}
              >
                Merged ({mergedCount})
              </button>
            )}
          </div>

          <button
            type="button"
            className="margin-bulk-btn"
            onClick={toggleBulkCollapse}
            title={bulkCollapsed ? 'Expand all margin cards' : 'Collapse all margin cards'}
            aria-label={bulkCollapsed ? 'Expand all margin cards' : 'Collapse all margin cards'}
          >
            {bulkCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
            <span>{bulkCollapsed ? 'Expand' : 'Collapse'}</span>
          </button>
        </div>
      )}

      <div
        ref={railRef}
        className="margin-rail"
        style={items.length > 0 ? { minHeight: `${totalHeight}px` } : undefined}
      >
        {items.length === 0 ? (
          <div className="margin-empty-hint">
            <MessageSquareQuote size={20} />
            <p className="margin-empty-title">
              {totalCount > 0 ? `No ${statusFilter} notes` : 'Margin Comments'}
            </p>
            <p className="margin-empty-desc">
              {totalCount > 0 ? (
                'Switch the filter above to view notes with other statuses.'
              ) : (
                <>
                  Highlight any span inside a finalized assistant reply to spawn an isolated side
                  thread directly off <code>R_k</code> with full KV-prefix reuse.
                </>
              )}
            </p>
          </div>
        ) : (
          items.map((item) => {
            const topPx = computedTops[item.key] ?? 0;
            const style = { top: `${topPx}px` };

            if (item.kind === 'draft') {
              const anchorStatus = tree.nodes[item.draft.anchorNodeId]?.status ?? 'final';
              return (
                <div
                  key={item.draft.id}
                  className="margin-rail-slot"
                  style={style}
                  ref={(el) => {
                    if (el) cardRefs.current.set(item.draft.id, el);
                    else cardRefs.current.delete(item.draft.id);
                  }}
                >
                  <DraftCommentCard
                    draft={item.draft}
                    anchorStatus={anchorStatus}
                    focused={focusedBranchId === item.draft.id}
                    hovered={hoveredBranchId === item.draft.id}
                    mainReasoningEffort={mainReasoningEffort}
                    mainWebSearch={mainWebSearch}
                    onFocus={onFocusBranch}
                    onHover={onHoverBranch}
                    onSubmit={onSubmitDraft}
                    onCancel={onCancelDraft}
                    onPreviewImage={onPreviewImage}
                  />
                </div>
              );
            }

            return (
              <div
                key={item.branch.id}
                className="margin-rail-slot"
                style={style}
                ref={(el) => {
                  if (el) cardRefs.current.set(item.branch.id, el);
                  else cardRefs.current.delete(item.branch.id);
                }}
              >
                <SideBranchCard
                  tree={tree}
                  branch={item.branch}
                  focused={focusedBranchId === item.branch.id}
                  hovered={hoveredBranchId === item.branch.id}
                  mainReasoningEffort={mainReasoningEffort}
                  mainWebSearch={mainWebSearch}
                  isStreaming={isBranchStreaming(item.branch.id)}
                  collapseControl={collapseControl}
                  expandNonce={
                    revealBranchRequest && revealBranchRequest.branchId === item.branch.id
                      ? revealBranchRequest.nonce
                      : 0
                  }
                  highlightedNodeId={highlightedNodeId}
                  onFocus={onFocusBranch}
                  onHover={onHoverBranch}
                  onSendFollowUp={onSendFollowUp}
                  onStopStream={onStopStream}
                  onToggleResolve={onToggleResolve}
                  onPrepareMerge={onPrepareMerge}
                  onCommitMerge={onCommitMerge}
                  onPromote={onPromote}
                  onPreviewImage={onPreviewImage}
                />
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
