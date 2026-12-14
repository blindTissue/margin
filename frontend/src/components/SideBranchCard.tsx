import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  GitMerge,
  Globe,
  ImagePlus,
  Loader2,
  RotateCcw,
  Send,
  Square,
  X,
} from 'lucide-react';
import {
  MAX_IMAGES_PER_MESSAGE,
  extractImageFilesFromDataTransfer,
  processImageFile,
} from '../core/images';
import { extractSideOpeningQuestion, getSideBranchNodes } from '../core/tree';
import type {
  BranchId,
  ConversationTree,
  ImageAttachment,
  ReasoningEffort,
  SideBranchMeta,
  TurnTelemetry,
} from '../core/types';
import type { MergePreviewResult } from '../hooks/useConversations';
import { MarkdownMessage } from './MarkdownMessage';
import { TelemetryStrip } from './TelemetryStrip';
import { ThinkingBlock } from './ThinkingBlock';
import { WebActivityBlock } from './WebActivityBlock';

interface SideBranchCardProps {
  tree: ConversationTree;
  branch: SideBranchMeta;
  focused: boolean;
  hovered: boolean;
  mainReasoningEffort: ReasoningEffort;
  mainWebSearch?: boolean;
  isStreaming: boolean;
  onFocus: (branchId: BranchId) => void;
  onHover: (branchId: BranchId | null) => void;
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
  collapseControl?: { version: number; collapsed: boolean } | null;
  expandNonce?: number;
  highlightedNodeId?: string | null;
}

export function SideBranchCard({
  tree,
  branch,
  focused,
  hovered,
  mainReasoningEffort,
  mainWebSearch = false,
  isStreaming,
  onFocus,
  onHover,
  onSendFollowUp,
  onStopStream,
  onToggleResolve,
  onPrepareMerge,
  onCommitMerge,
  onPromote,
  onPreviewImage,
  collapseControl = null,
  expandNonce = 0,
  highlightedNodeId = null,
}: SideBranchCardProps) {
  const [followUp, setFollowUp] = useState('');
  const [followUpImages, setFollowUpImages] = useState<ImageAttachment[]>([]);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(mainReasoningEffort);
  const [webSearch, setWebSearch] = useState<boolean>(mainWebSearch);
  const [collapsed, setCollapsed] = useState<boolean>(
    branch.status === 'resolved' || branch.status === 'merged',
  );
  const prevStatusRef = useRef(branch.status);
  const lastCollapseVersionRef = useRef(0);
  const lastExpandNonceRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (collapseControl && collapseControl.version !== lastCollapseVersionRef.current) {
      lastCollapseVersionRef.current = collapseControl.version;
      setCollapsed(collapseControl.collapsed);
    }
  }, [collapseControl]);

  useEffect(() => {
    if (expandNonce > 0 && expandNonce !== lastExpandNonceRef.current) {
      lastExpandNonceRef.current = expandNonce;
      setCollapsed(false);
    }
  }, [expandNonce]);

  useEffect(() => {
    if (prevStatusRef.current !== branch.status) {
      if (branch.status === 'resolved' || branch.status === 'merged') {
        setCollapsed(true);
      } else if (branch.status === 'open') {
        setCollapsed(false);
      }
      prevStatusRef.current = branch.status;
    }
  }, [branch.status]);

  const [mergeLoading, setMergeLoading] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [mergeDraft, setMergeDraft] = useState<MergePreviewResult | null>(null);
  const [mergeTakeawayText, setMergeTakeawayText] = useState('');

  const openingNode = tree.nodes[branch.openingNodeId];
  const quote = openingNode?.anchor?.quote ?? '';
  const branchNodes = getSideBranchNodes(tree, branch.id);
  const hasFinalAssistant = branchNodes.some(
    (n) => n.role === 'assistant' && (n.status === 'final' || n.status === 'stopped'),
  );

  const showCompact = collapsed;

  const appendFollowUpFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachError(null);
    const remaining = Math.max(0, MAX_IMAGES_PER_MESSAGE - followUpImages.length);
    if (remaining === 0) {
      setAttachError(`Up to ${MAX_IMAGES_PER_MESSAGE} images per message.`);
      return;
    }
    const slice = files.slice(0, remaining);
    try {
      const processed = await Promise.all(slice.map((f) => processImageFile(f)));
      setFollowUpImages((prev) => [...prev, ...processed].slice(0, MAX_IMAGES_PER_MESSAGE));
    } catch {
      setAttachError('Could not read the selected image file.');
    }
  };

  const handleFollowUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = followUp.trim();
    if ((!text && followUpImages.length === 0) || isStreaming) return;
    const imgs = followUpImages.length > 0 ? followUpImages : undefined;
    setFollowUp('');
    setFollowUpImages([]);
    await onSendFollowUp(branch.id, text, reasoningEffort, imgs, webSearch);
  };

  const handleStartMerge = async () => {
    setMergeLoading(true);
    setMergeError(null);
    try {
      const preview = await onPrepareMerge(branch.id);
      setMergeDraft(preview);
      setMergeTakeawayText(preview.takeaway);
    } catch (err) {
      setMergeError((err as Error).message);
    } finally {
      setMergeLoading(false);
    }
  };

  const handleConfirmMerge = () => {
    if (!mergeDraft || !mergeTakeawayText.trim()) return;
    onCommitMerge({
      branchId: branch.id,
      takeaway: mergeTakeawayText.trim(),
      condensed: mergeDraft.condensed,
      deltaTokens: mergeDraft.deltaTokens,
      condenseTelemetry: mergeDraft.condenseTelemetry,
    });
    setMergeDraft(null);
    setMergeTakeawayText('');
    setCollapsed(true);
  };

  if (showCompact) {
    const statusLabel =
      branch.status === 'resolved'
        ? 'Resolved'
        : branch.status === 'merged'
          ? 'Merged'
          : 'Open';
    return (
      <div
        className={`margin-card margin-card--collapsed margin-card--${branch.status} ${focused ? 'margin-card--focused' : ''} ${hovered ? 'margin-card--hovered' : ''}`}
        onClick={() => {
          setCollapsed(false);
          onFocus(branch.id);
        }}
        onMouseEnter={() => onHover(branch.id)}
        onMouseLeave={() => onHover(null)}
        data-branch-id={branch.id}
        title="Click to expand side thread"
      >
        <div className="margin-card-collapsed-row">
          <span className={`branch-badge branch-badge--${branch.status}`}>{statusLabel}</span>
          {isStreaming && <span className="pulse-dot" title="Streaming reply…" />}
          <span className="margin-quote-inline" title={quote}>
            “{quote}”
          </span>
          <ChevronDown size={14} />
        </div>
      </div>
    );
  }

  const isCardHighlighted =
    highlightedNodeId !== null &&
    (highlightedNodeId === branch.id ||
      highlightedNodeId === branch.openingNodeId ||
      branchNodes.some((n) => n.id === highlightedNodeId));

  return (
    <article
      className={`margin-card margin-card--${branch.status} ${focused ? 'margin-card--focused' : ''} ${hovered ? 'margin-card--hovered' : ''} ${isCardHighlighted ? 'jump-highlight' : ''}`}
      onClick={() => onFocus(branch.id)}
      onMouseEnter={() => onHover(branch.id)}
      onMouseLeave={() => onHover(null)}
      data-branch-id={branch.id}
    >
      <div className="margin-card-header">
        <div className="margin-quote-pill" title={quote}>
          “{quote}”
        </div>
        <div className="margin-card-header-right">
          <span className={`branch-badge branch-badge--${branch.status}`}>{branch.status}</span>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed(true);
            }}
            title="Collapse card without resolving"
            aria-label="Collapse card"
          >
            <ChevronUp size={13} />
          </button>
        </div>
      </div>

      <div className="margin-card-turns">
        {branchNodes.map((node) => {
          if (node.role === 'user') {
            const displayText =
              node.kind === 'side_opening'
                ? extractSideOpeningQuestion(node.content)
                : node.content;
            return (
              <div
                key={node.id}
                className={`side-turn side-turn--user ${highlightedNodeId === node.id ? 'side-turn--jump-highlight' : ''}`}
                data-node-id={node.id}
              >
                <div className="side-turn-label">You</div>
                {node.images && node.images.length > 0 && (
                  <div className="message-images message-images--compact">
                    {node.images.map((img) => (
                      <button
                        key={img.id}
                        type="button"
                        className="message-image-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPreviewImage?.(img);
                        }}
                        title={`Preview ${img.name}`}
                      >
                        <img src={img.dataUrl} alt={img.name} className="message-image-thumb" />
                      </button>
                    ))}
                  </div>
                )}
                {displayText && <div className="side-turn-text">{displayText}</div>}
              </div>
            );
          }

          return (
            <div
              key={node.id}
              className={`side-turn side-turn--assistant ${highlightedNodeId === node.id ? 'side-turn--jump-highlight' : ''}`}
              data-node-id={node.id}
            >
              <WebActivityBlock
                webActivity={node.webActivity}
                isStreaming={node.status === 'streaming'}
                hasAnswerContent={node.content.length > 0}
                compact
              />
              <ThinkingBlock
                reasoningContent={node.reasoningContent}
                isStreaming={node.status === 'streaming'}
                hasAnswerContent={node.content.length > 0}
                compact
              />
              {node.content ? (
                <MarkdownMessage nodeId={node.id} content={node.content} canHighlight={false} />
              ) : node.status === 'streaming' ? (
                <div className="streaming-placeholder">Generating reply…</div>
              ) : null}
              <TelemetryStrip telemetry={node.telemetry} status={node.status} compact />
            </div>
          );
        })}
      </div>

      {mergeDraft && (
        <div className="merge-preview-box" onClick={(e) => e.stopPropagation()}>
          <div className="merge-preview-header">
            <strong>Merge Takeaway Preview</strong>
            {mergeDraft.condensed ? (
              <span className="merge-badge merge-badge--condensed">
                Condensed ({mergeDraft.deltaTokens} delta tok)
              </span>
            ) : (
              <span className="merge-badge merge-badge--skipped">
                Condense skipped (&lt;150 tokens · {mergeDraft.deltaTokens} tok)
              </span>
            )}
          </div>

          {mergeDraft.condenseTelemetry && (
            <TelemetryStrip telemetry={mergeDraft.condenseTelemetry} compact />
          )}

          <textarea
            className="merge-preview-textarea"
            rows={3}
            value={mergeTakeawayText}
            onChange={(e) => setMergeTakeawayText(e.target.value)}
            placeholder="Edit the 1–2 sentence takeaway to append to mainLeafId…"
          />

          <div className="merge-preview-actions">
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={handleConfirmMerge}
              disabled={!mergeTakeawayText.trim()}
            >
              <GitMerge size={12} />
              <span>Commit Merge</span>
            </button>
            <button
              type="button"
              className="pill-btn"
              onClick={() => {
                setMergeDraft(null);
                setMergeTakeawayText('');
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {mergeError && <div className="card-error">{mergeError}</div>}

      <form
        className={`side-composer ${isDraggingImage ? 'side-composer--dragging' : ''}`}
        onSubmit={(e) => void handleFollowUpSubmit(e)}
        onClick={(e) => e.stopPropagation()}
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
          void appendFollowUpFiles(files);
        }}
      >
        <input
          type="text"
          className="side-composer-input"
          value={followUp}
          onChange={(e) => setFollowUp(e.target.value)}
          onPaste={(e) => {
            const files = extractImageFilesFromDataTransfer(e.clipboardData);
            if (files.length > 0) {
              e.preventDefault();
              void appendFollowUpFiles(files);
            }
          }}
          placeholder="Reply in side thread (paste, drop, or attach images)…"
          disabled={isStreaming}
        />
        {followUpImages.length > 0 && (
          <div className="composer-attachments composer-attachments--compact">
            {followUpImages.map((img) => (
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
                    setFollowUpImages((prev) => prev.filter((item) => item.id !== img.id))
                  }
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
            void appendFollowUpFiles(files);
          }}
        />
        <div className="side-composer-bar">
          <div className="side-composer-controls">
            <button
              type="button"
              className="pill-btn pill-btn--xs"
              onClick={() => fileInputRef.current?.click()}
              disabled={isStreaming || followUpImages.length >= MAX_IMAGES_PER_MESSAGE}
              title="Attach image (or paste / drag-and-drop)"
              aria-label="Attach image to side reply"
            >
              <ImagePlus size={13} />
              <span>Image{followUpImages.length > 0 ? ` (${followUpImages.length})` : ''}</span>
            </button>
            <button
              type="button"
              className={`pill-btn pill-btn--xs ${webSearch ? 'pill-btn--web-active' : ''}`}
              onClick={() => setWebSearch((prev) => !prev)}
              disabled={isStreaming}
              aria-pressed={webSearch}
              title="Enable autonomous web search & page reading for this side reply (defaults to main thread setting to preserve KV prefix)"
            >
              <Globe size={12} />
              <span>Web{webSearch ? ': On' : ''}</span>
            </button>
            <label className="effort-select-wrap">
              <span>Reasoning:</span>
              <select
                value={reasoningEffort}
                onChange={(e) => setReasoningEffort(e.target.value as ReasoningEffort)}
                aria-label="Side comment reasoning effort"
              >
                <option value="off">off</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </label>
          </div>

          {isStreaming ? (
            <button
              type="button"
              className="btn-stop btn-sm"
              onClick={() => onStopStream(branch.id)}
            >
              <Square size={11} />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              className="btn-primary btn-sm"
              disabled={!followUp.trim() && followUpImages.length === 0}
            >
              <Send size={11} />
              <span>Send</span>
            </button>
          )}
        </div>
      </form>

      <div className="margin-card-actions" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="action-link"
          onClick={() => {
            if (branch.status !== 'resolved') {
              setCollapsed(true);
            } else {
              setCollapsed(false);
            }
            onToggleResolve(branch.id);
          }}
          title={branch.status === 'resolved' ? 'Reopen side comment' : 'Collapse visually (no prompt effect)'}
        >
          {branch.status === 'resolved' ? <RotateCcw size={12} /> : <Check size={12} />}
          <span>{branch.status === 'resolved' ? 'Reopen' : 'Resolve'}</span>
        </button>

        <button
          type="button"
          className="action-link"
          onClick={() => void handleStartMerge()}
          disabled={!hasFinalAssistant || isStreaming || mergeLoading || branch.status === 'merged'}
          title="Append a 1–2 sentence takeaway at mainLeafId without mutating R_1..R_n"
        >
          {mergeLoading ? <Loader2 size={12} className="spin" /> : <GitMerge size={12} />}
          <span>{branch.status === 'merged' ? 'Merged' : 'Merge to Main'}</span>
        </button>

        <button
          type="button"
          className="action-link action-link--promote"
          onClick={() => onPromote(branch.id)}
          disabled={isStreaming}
          title="Zero-cost O(1) pointer swap making this side branch the active main path"
        >
          <ArrowUpRight size={12} />
          <span>Promote to Main</span>
        </button>
      </div>
    </article>
  );
}
