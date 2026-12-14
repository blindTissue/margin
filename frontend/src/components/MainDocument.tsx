import { useRef, useState } from 'react';
import {
  ChevronDown,
  GitBranch,
  GitMerge,
  ImagePlus,
  MessageSquarePlus,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  MAX_IMAGES_PER_MESSAGE,
  extractImageFilesFromDataTransfer,
  processImageFile,
} from '../core/images';
import {
  extractSideOpeningQuestion,
  getForkContinuationChildren,
  getMainPath,
} from '../core/tree';
import type {
  BranchId,
  ConversationTree,
  ImageAttachment,
  NodeId,
  ReasoningEffort,
  SideBranchMeta,
  TextAnchor,
  TreeNode,
} from '../core/types';
import { MarkdownMessage, type AnchorHighlightItem } from './MarkdownMessage';
import type { DraftCommentState } from './MarginRail';
import { TelemetryStrip } from './TelemetryStrip';
import { ThinkingBlock } from './ThinkingBlock';

export interface SelectionPopoverState {
  anchorNodeId: NodeId;
  anchor: TextAnchor;
  clientRect: { left: number; top: number; right: number; bottom: number };
}

interface MainDocumentProps {
  tree: ConversationTree;
  visibleBranchesByNode: Record<NodeId, SideBranchMeta[]>;
  draftComments?: DraftCommentState[];
  focusedBranchId: BranchId | null;
  hoveredBranchId: BranchId | null;
  isMainStreaming: boolean;
  mockMode: boolean;
  mainReasoningEffort: ReasoningEffort;
  onChangeMainReasoningEffort: (effort: ReasoningEffort) => void;
  selectionPopover: SelectionPopoverState | null;
  onSelectAnchor: (payload: SelectionPopoverState) => void;
  onStartCommentFromSelection: () => void;
  onDismissSelection: () => void;
  onFocusBranch: (branchId: BranchId) => void;
  onHoverBranch: (branchId: BranchId | null) => void;
  onSendMain: (
    text: string,
    effort: ReasoningEffort,
    images?: ImageAttachment[],
  ) => Promise<void>;
  onStopMain: () => void;
  onSwitchForkBranch: (forkNodeId: NodeId, targetChildId: NodeId) => void;
  onLoadDemoThread: () => void;
  registerNodeElement: (nodeId: NodeId, el: HTMLElement | null) => void;
  documentRef?: React.Ref<HTMLElement>;
  onContentLayoutChange?: () => void;
  onPreviewImage?: (img: ImageAttachment) => void;
}

function ForkBranchSwitcher({
  tree,
  forkNodeId,
  onSwitch,
}: {
  tree: ConversationTree;
  forkNodeId: NodeId;
  onSwitch: (forkNodeId: NodeId, targetChildId: NodeId) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { children, activeChildId } = getForkContinuationChildren(tree, forkNodeId);

  if (children.length <= 1) return null;

  const activeIdx = Math.max(
    0,
    children.findIndex((c) => c.id === activeChildId),
  );

  const labelForChild = (child: TreeNode, index: number): string => {
    if (child.kind === 'side_opening') {
      const q = extractSideOpeningQuestion(child.content);
      return `Branch ${index + 1} (Promoted): ${q.slice(0, 38)}`;
    }
    if (child.kind === 'merge') {
      return `Branch ${index + 1} (Merge): ${child.mergeMeta?.quote.slice(0, 32) ?? 'Takeaway'}`;
    }
    return `Branch ${index + 1} (Main): ${child.content.slice(0, 38)}`;
  };

  return (
    <div className="branch-switcher">
      <button
        type="button"
        className="branch-switcher-pill"
        onClick={() => setMenuOpen((prev) => !prev)}
        title="Switch between continuation branches forked at this reply (O(1) pointer swap)"
      >
        <GitBranch size={12} />
        <span>
          Branch {activeIdx + 1} / {children.length}
        </span>
        <ChevronDown size={12} />
      </button>

      {menuOpen && (
        <div className="branch-switcher-menu" role="menu">
          {children.map((child, idx) => {
            const isCurrent = child.id === activeChildId;
            return (
              <button
                key={child.id}
                type="button"
                role="menuitem"
                className={`branch-switcher-option ${isCurrent ? 'branch-switcher-option--active' : ''}`}
                onClick={() => {
                  onSwitch(forkNodeId, child.id);
                  setMenuOpen(false);
                }}
              >
                <span>{labelForChild(child, idx)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const EMPTY_DRAFTS: DraftCommentState[] = [];

export function MainDocument({
  tree,
  visibleBranchesByNode,
  draftComments = EMPTY_DRAFTS,
  focusedBranchId,
  hoveredBranchId,
  isMainStreaming,
  mockMode,
  mainReasoningEffort,
  onChangeMainReasoningEffort,
  selectionPopover,
  onSelectAnchor,
  onStartCommentFromSelection,
  onDismissSelection,
  onFocusBranch,
  onHoverBranch,
  onSendMain,
  onStopMain,
  onSwitchForkBranch,
  onLoadDemoThread,
  registerNodeElement,
  documentRef,
  onContentLayoutChange,
  onPreviewImage,
}: MainDocumentProps) {
  const [input, setInput] = useState('');
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const reasoningEffort = mainReasoningEffort;
  const setReasoningEffort = onChangeMainReasoningEffort;

  const mainPath = getMainPath(tree).filter((n) => n.kind !== 'system');

  const appendFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachError(null);
    const remaining = Math.max(0, MAX_IMAGES_PER_MESSAGE - pendingImages.length);
    if (remaining === 0) {
      setAttachError(`Up to ${MAX_IMAGES_PER_MESSAGE} images per message.`);
      return;
    }
    const slice = files.slice(0, remaining);
    try {
      const processed = await Promise.all(slice.map((f) => processImageFile(f)));
      setPendingImages((prev) => [...prev, ...processed].slice(0, MAX_IMAGES_PER_MESSAGE));
    } catch {
      setAttachError('Could not read the selected image file.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if ((!text && pendingImages.length === 0) || isMainStreaming) return;
    const imgs = pendingImages.length > 0 ? pendingImages : undefined;
    setInput('');
    setPendingImages([]);
    setAttachError(null);
    onDismissSelection();
    await onSendMain(text, reasoningEffort, imgs);
  };

  return (
    <section
      ref={documentRef}
      className="main-document"
      aria-label="Main conversation document"
      onLoadCapture={onContentLayoutChange}
    >
      {selectionPopover && (
        <div
          className="selection-popover"
          style={{
            left: `${Math.max(16, (selectionPopover.clientRect.left + selectionPopover.clientRect.right) / 2)}px`,
            top: `${Math.max(56, selectionPopover.clientRect.top - 42)}px`,
          }}
        >
          <button
            type="button"
            className="selection-popover-btn"
            onMouseDown={(e) => {
              e.preventDefault();
              onStartCommentFromSelection();
            }}
          >
            <MessageSquarePlus size={14} />
            <span>Comment</span>
          </button>
        </div>
      )}

      <div className="document-stream">
        {mainPath.length === 0 ? (
          <div className="welcome-card">
            <div className="welcome-badge">Immutable Prefix-Tree Chat</div>
            <h2>Document-Style Margin Comments with Exact KV-Prefix Reuse</h2>
            <p>
              Ask a question below. Highlight any text inside a finalized assistant reply{' '}
              <code>R_k</code> to branch a Google Docs–style margin thread anchored directly at{' '}
              <code>R_k</code>—keeping <code>[Root .. R_k]</code> 100% byte-identical in SGLang’s
              RadixAttention cache.
            </p>
            <div className="welcome-hints">
              <button
                type="button"
                className="starter-chip"
                onClick={() =>
                  void onSendMain(
                    'Explain how SGLang RadixAttention caches KV prefixes across branching conversations and why append-only merges outperform in-place edits.',
                    reasoningEffort,
                  )
                }
              >
                Explain SGLang RadixAttention prefix caching
              </button>
              <button
                type="button"
                className="starter-chip"
                onClick={() =>
                  void onSendMain(
                    'Compare FP8 KV cache vs BF16 KV cache trade-offs for serving Qwen4-35B-A3B on NVIDIA DGX Spark (GB10).',
                    reasoningEffort,
                  )
                }
              >
                Compare FP8 vs BF16 KV cache on GB10
              </button>
              {mockMode && (
                <button
                  type="button"
                  className="starter-chip starter-chip--accent"
                  onClick={onLoadDemoThread}
                >
                  <Sparkles size={13} />
                  <span>Load Pre-Populated Demo Thread</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          mainPath.map((node) => {
            if (node.kind === 'merge') {
              const meta = node.mergeMeta;
              const takeawayOnly = node.content.replace(/^\[Side-note takeaway on "[^"]*"\]:\s*/, '');
              return (
                <div key={node.id} className="merge-timeline-card" data-node-id={node.id}>
                  <div className="merge-timeline-header">
                    <span className="merge-timeline-title">
                      <GitMerge size={13} />
                      <span>Merged Side-Note Takeaway</span>
                    </span>
                    {meta && (
                      <span className="merge-timeline-meta">
                        {meta.condensed
                          ? `Condensed from ${meta.deltaTokens} delta tok`
                          : `Direct (<150 tok · ${meta.deltaTokens} tok)`}
                      </span>
                    )}
                  </div>
                  {meta?.quote && (
                    <div className="merge-timeline-quote">On “{meta.quote}”</div>
                  )}
                  <p className="merge-timeline-body">{takeawayOnly}</p>
                  {meta?.condenseTelemetry && (
                    <TelemetryStrip telemetry={meta.condenseTelemetry} compact />
                  )}
                </div>
              );
            }

            if (node.role === 'user') {
              const isPromotedSide = node.kind === 'side_opening';
              const displayContent = isPromotedSide
                ? extractSideOpeningQuestion(node.content)
                : node.content;
              return (
                <div key={node.id} className="doc-turn doc-turn--user" data-node-id={node.id}>
                  <div className="doc-turn-meta">
                    <span className="role-label">You</span>
                    {isPromotedSide && (
                      <span className="promoted-tag">Promoted Side Thread</span>
                    )}
                  </div>
                  {isPromotedSide && node.anchor?.quote && (
                    <div className="promoted-quote-pill">“{node.anchor.quote}”</div>
                  )}
                  {node.images && node.images.length > 0 && (
                    <div className="message-images">
                      {node.images.map((img) => (
                        <button
                          key={img.id}
                          type="button"
                          className="message-image-btn"
                          onClick={() => onPreviewImage?.(img)}
                          title={`Preview ${img.name}`}
                        >
                          <img src={img.dataUrl} alt={img.name} className="message-image-thumb" />
                        </button>
                      ))}
                    </div>
                  )}
                  {displayContent && <div className="doc-user-text">{displayContent}</div>}
                </div>
              );
            }

            // Assistant reply R_k on active main path
            const canHighlight = node.status === 'final' || node.status === 'stopped';
            const branchesForNode = visibleBranchesByNode[node.id] ?? [];
            const draftsForNode = draftComments.filter((d) => d.anchorNodeId === node.id);
            const anchors: AnchorHighlightItem[] = branchesForNode
              .map((branch): AnchorHighlightItem | null => {
                const opening = tree.nodes[branch.openingNodeId];
                if (!opening?.anchor) return null;
                return {
                  branchId: branch.id,
                  anchor: opening.anchor,
                  status: branch.status,
                };
              })
              .filter((x): x is AnchorHighlightItem => x !== null);

            for (const draft of draftsForNode) {
              anchors.push({
                branchId: draft.id,
                anchor: draft.anchor,
                status: 'draft',
              });
            }

            return (
              <article
                key={node.id}
                ref={(el) => registerNodeElement(node.id, el)}
                className="doc-turn doc-turn--assistant"
                data-node-id={node.id}
              >
                <div className="doc-turn-meta">
                  <div className="doc-turn-meta-left">
                    <span className="role-label role-label--assistant">Assistant</span>
                    {canHighlight && (
                      <span className="highlight-hint">Select text to comment</span>
                    )}
                    {node.status === 'streaming' && (
                      <span className="streaming-pill">Streaming…</span>
                    )}
                  </div>
                  <div className="doc-turn-meta-right">
                    {draftsForNode.length > 0 && (
                      <span className="note-count-pill note-count-pill--draft">
                        {draftsForNode.length}{' '}
                        {draftsForNode.length === 1 ? 'draft' : 'drafts'}
                      </span>
                    )}
                    {branchesForNode.length > 0 && (
                      <span className="note-count-pill">
                        {branchesForNode.length}{' '}
                        {branchesForNode.length === 1 ? 'note' : 'notes'}
                      </span>
                    )}
                    <ForkBranchSwitcher
                      tree={tree}
                      forkNodeId={node.id}
                      onSwitch={onSwitchForkBranch}
                    />
                  </div>
                </div>

                <ThinkingBlock
                  reasoningContent={node.reasoningContent}
                  isStreaming={node.status === 'streaming'}
                  hasAnswerContent={node.content.length > 0}
                />

                {node.content ? (
                  <MarkdownMessage
                    nodeId={node.id}
                    content={node.content}
                    canHighlight={canHighlight}
                    anchors={anchors}
                    focusedBranchId={focusedBranchId}
                    hoveredBranchId={hoveredBranchId}
                    onSelectAnchor={onSelectAnchor}
                    onFocusBranch={onFocusBranch}
                    onHoverBranch={onHoverBranch}
                  />
                ) : node.status === 'streaming' ? (
                  <div className="streaming-placeholder">Waiting for tokens…</div>
                ) : null}

                <TelemetryStrip telemetry={node.telemetry} status={node.status} />
              </article>
            );
          })
        )}
      </div>

      <form
        className={`main-composer ${isDraggingImage ? 'main-composer--dragging' : ''}`}
        onSubmit={(e) => void handleSubmit(e)}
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
      >
        {pendingImages.length > 0 && (
          <div className="composer-attachments">
            {pendingImages.map((img) => (
              <div key={img.id} className="attachment-thumb">
                <button
                  type="button"
                  className="attachment-thumb-preview"
                  onClick={() => onPreviewImage?.(img)}
                  title={`Preview ${img.name}`}
                >
                  <img src={img.dataUrl} alt={img.name} />
                </button>
                <button
                  type="button"
                  className="attachment-remove"
                  onClick={() =>
                    setPendingImages((prev) => prev.filter((item) => item.id !== img.id))
                  }
                  aria-label={`Remove ${img.name}`}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        {attachError && <div className="card-error">{attachError}</div>}
        <textarea
          className="main-composer-textarea"
          rows={3}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={(e) => {
            const files = extractImageFilesFromDataTransfer(e.clipboardData);
            if (files.length > 0) {
              e.preventDefault();
              void appendFiles(files);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSubmit(e);
            }
          }}
          placeholder="Continue the main conversation… (Enter to send, paste or drop images)"
          disabled={isMainStreaming}
        />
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
        <div className="main-composer-footer">
          <div className="main-composer-controls">
            <button
              type="button"
              className="pill-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={isMainStreaming || pendingImages.length >= MAX_IMAGES_PER_MESSAGE}
              title="Attach image (or paste / drag-and-drop)"
              aria-label="Attach image"
            >
              <ImagePlus size={14} />
              <span>Image{pendingImages.length > 0 ? ` (${pendingImages.length})` : ''}</span>
            </button>
            <label className="effort-select-wrap">
              <span>Reasoning:</span>
              <select
                value={reasoningEffort}
                onChange={(e) => setReasoningEffort(e.target.value as ReasoningEffort)}
                aria-label="Main thread reasoning effort"
              >
                <option value="off">off</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </label>
          </div>

          <div className="main-composer-actions">
            {isMainStreaming ? (
              <button type="button" className="btn-stop" onClick={onStopMain}>
                <Square size={13} />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                className="btn-primary"
                disabled={!input.trim() && pendingImages.length === 0}
              >
                <Send size={13} />
                <span>Send</span>
              </button>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}
