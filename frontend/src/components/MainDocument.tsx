import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  GitBranch,
  GitFork,
  GitMerge,
  Globe,
  ImagePlus,
  MessageSquarePlus,
  Pencil,
  RefreshCw,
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
import { WebActivityBlock } from './WebActivityBlock';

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
  highlightedNodeId?: NodeId | null;
  isMainStreaming: boolean;
  mockMode: boolean;
  mainReasoningEffort: ReasoningEffort;
  onChangeMainReasoningEffort: (effort: ReasoningEffort) => void;
  mainWebSearch: boolean;
  onChangeMainWebSearch: (enabled: boolean) => void;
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
    webSearch?: boolean,
  ) => Promise<void>;
  onStopMain: () => void;
  onSwitchForkBranch: (forkNodeId: NodeId, targetChildId: NodeId) => void;
  onEditAndForkUser?: (
    targetUserNodeId: NodeId,
    text: string,
    effort: ReasoningEffort,
    images?: ImageAttachment[],
    webSearch?: boolean,
  ) => Promise<void>;
  onRegenerateAssistant?: (
    targetAssistantNodeId: NodeId,
    effort: ReasoningEffort,
    webSearch?: boolean,
  ) => Promise<void>;
  onBranchFromAssistant?: (
    anchorAssistantNodeId: NodeId,
    text: string,
    effort: ReasoningEffort,
    images?: ImageAttachment[],
    webSearch?: boolean,
  ) => Promise<void>;
  onLoadDemoThread: () => void;
  onUpdateSystemPrompt?: (prompt: string) => void;
  registerNodeElement: (nodeId: NodeId, el: HTMLElement | null) => void;
  documentRef?: React.Ref<HTMLElement>;
  onContentLayoutChange?: () => void;
  onPreviewImage?: (img: ImageAttachment) => void;
}

function ForkBranchSwitcher({
  tree,
  forkNodeId,
  variant = 'continuation',
  disabled = false,
  onSwitch,
}: {
  tree: ConversationTree;
  forkNodeId: NodeId;
  variant?: 'continuation' | 'response' | 'root';
  disabled?: boolean;
  onSwitch: (forkNodeId: NodeId, targetChildId: NodeId) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const { children, activeChildId } = getForkContinuationChildren(tree, forkNodeId);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  if (children.length <= 1) return null;

  const activeIdx = Math.max(
    0,
    children.findIndex((c) => c.id === activeChildId),
  );

  const kindMetaForChild = (child: TreeNode): { tag: string; preview: string } => {
    const imgPrefix = child.images && child.images.length > 0 ? `[${child.images.length} img] ` : '';
    if (variant === 'response') {
      const eff = child.telemetry?.reasoningEffort ? `effort: ${child.telemetry.reasoningEffort}` : child.status;
      const kv =
        child.telemetry?.cacheHitRate != null
          ? ` · ${Math.round(child.telemetry.cacheHitRate * 100)}% KV`
          : '';
      return {
        tag: `${eff}${kv}`,
        preview: (child.content.replace(/\s+/g, ' ').trim() || '(streaming…)').slice(0, 56),
      };
    }
    if (child.kind === 'side_opening') {
      const q = extractSideOpeningQuestion(child.content);
      return {
        tag: 'Promoted',
        preview: `${imgPrefix}${q || child.anchor?.quote || 'Side branch'}`.slice(0, 52),
      };
    }
    if (child.kind === 'merge') {
      return {
        tag: 'Merge',
        preview: child.mergeMeta?.quote
          ? `On “${child.mergeMeta.quote.slice(0, 36)}”`
          : 'Merged takeaway',
      };
    }
    return {
      tag: variant === 'root' ? 'Prompt' : 'Main',
      preview: `${imgPrefix}${child.content.replace(/\s+/g, ' ').trim() || 'Continuation'}`.slice(0, 52),
    };
  };

  const stepBranch = (delta: number) => {
    if (disabled) return;
    const nextIdx = (activeIdx + delta + children.length) % children.length;
    onSwitch(forkNodeId, children[nextIdx].id);
    setMenuOpen(false);
  };

  const activeMeta = kindMetaForChild(children[activeIdx]);
  const isResponse = variant === 'response';
  const unitLabel = isResponse ? 'Version' : 'Branch';
  const barLabel =
    variant === 'root'
      ? 'Edited prompt branches'
      : isResponse
        ? 'Reply versions'
        : 'Forked continuation';

  return (
    <div
      className={`branch-fork-bar ${isResponse ? 'branch-fork-bar--response' : ''} ${variant === 'root' ? 'branch-fork-bar--root' : ''}`}
      ref={wrapRef}
    >
      <div className="branch-fork-label">
        {isResponse ? <RefreshCw size={12} /> : <GitBranch size={13} />}
        <span>{barLabel}</span>
        <span className="branch-fork-active-preview" title={activeMeta.preview}>
          · {activeMeta.tag}
          {!isResponse ? `: ${activeMeta.preview}` : ''}
        </span>
      </div>

      <div className="branch-switcher">
        <div className="branch-switcher-stepper">
          <button
            type="button"
            className="branch-stepper-btn"
            onClick={() => stepBranch(-1)}
            disabled={disabled}
            title={isResponse ? 'Previous version' : 'Previous branch'}
            aria-label={isResponse ? 'Previous version' : 'Previous branch'}
          >
            <ChevronLeft size={13} />
          </button>
          <button
            type="button"
            className="branch-switcher-pill"
            onClick={() => setMenuOpen((prev) => !prev)}
            disabled={disabled}
            aria-expanded={menuOpen}
            title={
              isResponse
                ? 'Switch between regenerated reply versions (O(1) pointer swap)'
                : 'Switch between continuation branches forked at this node (O(1) pointer swap)'
            }
          >
            <span>
              {unitLabel} {activeIdx + 1} / {children.length}
            </span>
            <ChevronDown size={12} />
          </button>
          <button
            type="button"
            className="branch-stepper-btn"
            onClick={() => stepBranch(1)}
            disabled={disabled}
            title={isResponse ? 'Next version' : 'Next branch'}
            aria-label={isResponse ? 'Next version' : 'Next branch'}
          >
            <ChevronRight size={13} />
          </button>
        </div>

        {menuOpen && (
          <div className="branch-switcher-menu" role="menu">
            {children.map((child, idx) => {
              const isCurrent = child.id === activeChildId;
              const meta = kindMetaForChild(child);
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
                  <span className="branch-switcher-option-top">
                    <span className="branch-switcher-option-title">
                      {unitLabel} {idx + 1} ({meta.tag})
                    </span>
                    {isCurrent && <Check size={12} />}
                  </span>
                  <span className="branch-switcher-option-preview">{meta.preview}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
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
  highlightedNodeId = null,
  isMainStreaming,
  mockMode,
  mainReasoningEffort,
  onChangeMainReasoningEffort,
  mainWebSearch,
  onChangeMainWebSearch,
  selectionPopover,
  onSelectAnchor,
  onStartCommentFromSelection,
  onDismissSelection,
  onFocusBranch,
  onHoverBranch,
  onSendMain,
  onStopMain,
  onSwitchForkBranch,
  onEditAndForkUser,
  onRegenerateAssistant,
  onBranchFromAssistant,
  onLoadDemoThread,
  onUpdateSystemPrompt,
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

  // Inline Turn Forking states
  const [editingUserNodeId, setEditingUserNodeId] = useState<NodeId | null>(null);
  const [editUserText, setEditUserText] = useState('');
  const [editUserImages, setEditUserImages] = useState<ImageAttachment[]>([]);
  const [editEffort, setEditEffort] = useState<ReasoningEffort>(mainReasoningEffort);

  const [branchingFromNodeId, setBranchingFromNodeId] = useState<NodeId | null>(null);
  const [branchText, setBranchText] = useState('');
  const [branchEffort, setBranchEffort] = useState<ReasoningEffort>(mainReasoningEffort);

  const [copiedNodeId, setCopiedNodeId] = useState<NodeId | null>(null);
  const [sysPromptOpen, setSysPromptOpen] = useState(false);
  const rootSystemPrompt = tree.nodes[tree.rootId]?.content ?? '';
  const [sysPromptDraft, setSysPromptDraft] = useState(rootSystemPrompt);

  useEffect(() => {
    setEditingUserNodeId(null);
    setBranchingFromNodeId(null);
    setSysPromptOpen(false);
    setSysPromptDraft(tree.nodes[tree.rootId]?.content ?? '');
  }, [tree.id, tree.rootId]);

  const handleCopyNode = async (node: TreeNode) => {
    try {
      await navigator.clipboard.writeText(node.content);
      setCopiedNodeId(node.id);
      setTimeout(() => {
        setCopiedNodeId((prev) => (prev === node.id ? null : prev));
      }, 1500);
    } catch {
      // ignore clipboard errors in headless/restricted environments
    }
  };

  const openEditUser = (node: TreeNode) => {
    setBranchingFromNodeId(null);
    setEditingUserNodeId(node.id);
    setEditUserText(node.content);
    setEditUserImages(node.images ? [...node.images] : []);
    setEditEffort(mainReasoningEffort);
  };

  const submitEditUser = async (nodeId: NodeId) => {
    const trimmed = editUserText.trim();
    if ((!trimmed && editUserImages.length === 0) || isMainStreaming || !onEditAndForkUser) return;
    const imgs = editUserImages.length > 0 ? editUserImages : undefined;
    setEditingUserNodeId(null);
    setEditUserText('');
    setEditUserImages([]);
    onDismissSelection();
    await onEditAndForkUser(nodeId, trimmed, editEffort, imgs, mainWebSearch);
  };

  const openBranchFromAssistant = (nodeId: NodeId) => {
    setEditingUserNodeId(null);
    setBranchingFromNodeId(nodeId);
    setBranchText('');
    setBranchEffort(mainReasoningEffort);
  };

  const submitBranchFromAssistant = async (anchorNodeId: NodeId) => {
    const trimmed = branchText.trim();
    if (!trimmed || isMainStreaming || !onBranchFromAssistant) return;
    setBranchingFromNodeId(null);
    setBranchText('');
    onDismissSelection();
    await onBranchFromAssistant(anchorNodeId, trimmed, branchEffort, undefined, mainWebSearch);
  };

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
    await onSendMain(text, reasoningEffort, imgs, mainWebSearch);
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

            {onUpdateSystemPrompt && (
              <div className="welcome-sysprompt">
                <button
                  type="button"
                  className="welcome-sysprompt-toggle"
                  onClick={() => setSysPromptOpen((p) => !p)}
                  aria-expanded={sysPromptOpen}
                >
                  {sysPromptOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span>Customize System Prompt (frozen after Turn 1 for KV-prefix caching)</span>
                </button>
                {sysPromptOpen && (
                  <div className="welcome-sysprompt-body">
                    <textarea
                      className="inline-fork-textarea"
                      rows={3}
                      value={sysPromptDraft}
                      onChange={(e) => {
                        setSysPromptDraft(e.target.value);
                        onUpdateSystemPrompt(e.target.value);
                      }}
                      aria-label="System prompt"
                      placeholder="Define the assistant's persona or formatting instructions…"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            <ForkBranchSwitcher
              tree={tree}
              forkNodeId={tree.rootId}
              variant="root"
              disabled={isMainStreaming}
              onSwitch={onSwitchForkBranch}
            />
            {mainPath.map((node) => {
            if (node.kind === 'merge') {
              const meta = node.mergeMeta;
              const takeawayOnly = node.content.replace(/^\[Side-note takeaway on "[^"]*"\]:\s*/, '');
              return (
                <div
                  key={node.id}
                  className={`merge-timeline-card ${highlightedNodeId === node.id ? 'jump-highlight' : ''}`}
                  data-node-id={node.id}
                >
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
              const isEditing = editingUserNodeId === node.id;
              return (
                <div
                  key={node.id}
                  className={`doc-turn doc-turn--user ${highlightedNodeId === node.id ? 'jump-highlight' : ''}`}
                  data-node-id={node.id}
                >
                  <div className="doc-turn-meta">
                    <div className="doc-turn-meta-left">
                      <span className="role-label">You</span>
                      {isPromotedSide && (
                        <span className="promoted-tag">Promoted Side Thread</span>
                      )}
                    </div>
                    <div className="doc-turn-meta-right">
                      {!isPromotedSide && onEditAndForkUser && !isEditing && (
                        <button
                          type="button"
                          className="turn-action-btn"
                          onClick={() => openEditUser(node)}
                          disabled={isMainStreaming}
                          title="Edit prompt as a new branch — keeps earlier KV prefix cached and preserves this branch"
                        >
                          <Pencil size={12} />
                          <span>Edit &amp; Fork</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {isPromotedSide && node.anchor?.quote && (
                    <div className="promoted-quote-pill">“{node.anchor.quote}”</div>
                  )}
                  {isEditing ? (
                    <form
                      className="inline-fork-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submitEditUser(node.id);
                      }}
                    >
                      <div className="inline-fork-hint">
                        <GitFork size={12} />
                        <span>
                          Creates an immutable sibling branch — previous turns &amp; margin notes stay intact.
                        </span>
                      </div>
                      {editUserImages.length > 0 && (
                        <div className="composer-attachments composer-attachments--compact">
                          {editUserImages.map((img) => (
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
                                  setEditUserImages((prev) => prev.filter((item) => item.id !== img.id))
                                }
                                aria-label={`Remove ${img.name}`}
                              >
                                <X size={10} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      <textarea
                        className="inline-fork-textarea"
                        rows={3}
                        autoFocus
                        value={editUserText}
                        onChange={(e) => setEditUserText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            void submitEditUser(node.id);
                          } else if (e.key === 'Escape') {
                            setEditingUserNodeId(null);
                          }
                        }}
                        aria-label="Edit and fork prompt"
                      />
                      <div className="inline-fork-footer">
                        <label className="effort-select-wrap">
                          <span>Reasoning:</span>
                          <select
                            value={editEffort}
                            onChange={(e) => setEditEffort(e.target.value as ReasoningEffort)}
                            aria-label="Forked prompt reasoning effort"
                          >
                            <option value="off">off</option>
                            <option value="low">low</option>
                            <option value="medium">medium</option>
                            <option value="high">high</option>
                          </select>
                        </label>
                        <div className="inline-fork-actions">
                          <button
                            type="button"
                            className="pill-btn pill-btn--xs"
                            onClick={() => setEditingUserNodeId(null)}
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="btn-primary btn-sm"
                            disabled={(!editUserText.trim() && editUserImages.length === 0) || isMainStreaming}
                          >
                            <GitFork size={12} />
                            <span>Fork &amp; Send</span>
                          </button>
                        </div>
                      </div>
                    </form>
                  ) : (
                    <>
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
                    </>
                  )}
                </div>
              );
            }

            // Assistant reply R_k on active main path — allow highlighting as soon as content streams
            const canHighlight = node.content.length > 0 && node.status !== 'error';
            const canBranchFromHere = node.status === 'final' || node.status === 'stopped';
            const isBranchingHere = branchingFromNodeId === node.id;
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
                className={`doc-turn doc-turn--assistant ${highlightedNodeId === node.id ? 'jump-highlight' : ''}`}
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
                    {node.content && (
                      <button
                        type="button"
                        className="turn-action-btn"
                        onClick={() => void handleCopyNode(node)}
                        title="Copy assistant reply Markdown"
                      >
                        {copiedNodeId === node.id ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedNodeId === node.id ? 'Copied' : 'Copy'}</span>
                      </button>
                    )}
                    {node.status !== 'streaming' && onRegenerateAssistant && (
                      <button
                        type="button"
                        className="turn-action-btn"
                        onClick={() =>
                          void onRegenerateAssistant(node.id, reasoningEffort, mainWebSearch)
                        }
                        disabled={isMainStreaming}
                        title={`Regenerate reply as a new version (effort: ${reasoningEffort}) — keeps [Root .. U_k] KV-cached`}
                      >
                        <RefreshCw size={12} />
                        <span>Regenerate</span>
                      </button>
                    )}
                    {canBranchFromHere && onBranchFromAssistant && (
                      <button
                        type="button"
                        className={`turn-action-btn ${isBranchingHere ? 'turn-action-btn--active' : ''}`}
                        onClick={() =>
                          isBranchingHere
                            ? setBranchingFromNodeId(null)
                            : openBranchFromAssistant(node.id)
                        }
                        disabled={isMainStreaming}
                        title="Start a new main-thread branch from this reply without losing later turns"
                      >
                        <GitFork size={12} />
                        <span>Branch</span>
                      </button>
                    )}
                  </div>
                </div>

                <WebActivityBlock
                  webActivity={node.webActivity}
                  isStreaming={node.status === 'streaming'}
                  hasAnswerContent={node.content.length > 0}
                />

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

                {node.parentId && (
                  <ForkBranchSwitcher
                    tree={tree}
                    forkNodeId={node.parentId}
                    variant="response"
                    disabled={isMainStreaming}
                    onSwitch={onSwitchForkBranch}
                  />
                )}

                <ForkBranchSwitcher
                  tree={tree}
                  forkNodeId={node.id}
                  variant="continuation"
                  disabled={isMainStreaming}
                  onSwitch={onSwitchForkBranch}
                />

                {isBranchingHere && (
                  <form
                    className="inline-fork-form inline-fork-form--branch"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitBranchFromAssistant(node.id);
                    }}
                  >
                    <div className="inline-fork-hint">
                      <GitFork size={12} />
                      <span>
                        Branch a new continuation from this reply — keeps <code>[Root .. R_k]</code>{' '}
                        cached and preserves later turns.
                      </span>
                    </div>
                    <textarea
                      className="inline-fork-textarea"
                      rows={2}
                      autoFocus
                      value={branchText}
                      onChange={(e) => setBranchText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void submitBranchFromAssistant(node.id);
                        } else if (e.key === 'Escape') {
                          setBranchingFromNodeId(null);
                        }
                      }}
                      placeholder="Ask a new follow-up branching from this reply…"
                      aria-label="New branch follow-up"
                    />
                    <div className="inline-fork-footer">
                      <label className="effort-select-wrap">
                        <span>Reasoning:</span>
                        <select
                          value={branchEffort}
                          onChange={(e) => setBranchEffort(e.target.value as ReasoningEffort)}
                          aria-label="New branch reasoning effort"
                        >
                          <option value="off">off</option>
                          <option value="low">low</option>
                          <option value="medium">medium</option>
                          <option value="high">high</option>
                        </select>
                      </label>
                      <div className="inline-fork-actions">
                        <button
                          type="button"
                          className="pill-btn pill-btn--xs"
                          onClick={() => setBranchingFromNodeId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="btn-primary btn-sm"
                          disabled={!branchText.trim() || isMainStreaming}
                        >
                          <Send size={11} />
                          <span>Branch &amp; Send</span>
                        </button>
                      </div>
                    </div>
                  </form>
                )}
              </article>
            );
          })}
          </>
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
            <button
              type="button"
              className={`pill-btn ${mainWebSearch ? 'pill-btn--web-active' : ''}`}
              onClick={() => onChangeMainWebSearch(!mainWebSearch)}
              disabled={isMainStreaming}
              aria-pressed={mainWebSearch}
              title={
                mainWebSearch
                  ? 'Web access ON — assistant can autonomously search the web and read pages (up to 5 rounds)'
                  : 'Enable autonomous web search and URL reading for assistant turns'
              }
            >
              <Globe size={13} />
              <span>Web{mainWebSearch ? ': On' : ''}</span>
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
