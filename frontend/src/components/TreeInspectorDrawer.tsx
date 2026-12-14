import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Check, Copy, GitBranch, X } from 'lucide-react';
import {
  INSPECTOR_DEFAULT_WIDTH,
  INSPECTOR_MAX_WIDTH,
  INSPECTOR_MIN_WIDTH,
  clampInspectorWidth,
} from '../core/storage';
import {
  buildPrompt,
  computeConversationCacheStats,
  extractSideOpeningQuestion,
  getChildrenMap,
  getForkContinuationChildren,
  getMainPath,
  getPathToNode,
} from '../core/tree';
import type { BranchId, ConversationTree, NodeId, TreeNode } from '../core/types';

interface TreeInspectorDrawerProps {
  open: boolean;
  tree: ConversationTree;
  width?: number;
  onChangeWidth?: (width: number) => void;
  onClose: () => void;
  onSwitchForkBranch?: (forkNodeId: NodeId, targetChildId: NodeId) => void;
  onFocusBranch?: (branchId: BranchId) => void;
  onSelectNode?: (nodeId: NodeId) => void;
}

export function TreeInspectorDrawer({
  open,
  tree,
  width = INSPECTOR_DEFAULT_WIDTH,
  onChangeWidth,
  onClose,
  onSwitchForkBranch,
  onFocusBranch,
  onSelectNode,
}: TreeInspectorDrawerProps) {
  const [selectedNodeId, setSelectedNodeId] = useState<NodeId>(tree.mainLeafId);
  const [copied, setCopied] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedNodeId(tree.mainLeafId);
    }
    // Sync selection to the latest mainLeafId when opening the drawer or switching conversations
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tree.id]);

  useEffect(() => {
    if (!isDragging) return;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (e: MouseEvent) => {
      const state = dragStateRef.current;
      if (!state || !onChangeWidth) return;
      const delta = state.startX - e.clientX;
      const next = clampInspectorWidth(state.startWidth + delta, window.innerWidth);
      onChangeWidth(next);
    };

    const onMouseUp = () => {
      dragStateRef.current = null;
      setIsDragging(false);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [isDragging, onChangeWidth]);

  const effectiveSelectedId = tree.nodes[selectedNodeId] ? selectedNodeId : tree.mainLeafId;

  const mainPathIds = useMemo(
    () => new Set(getMainPath(tree).map((n) => n.id)),
    [tree],
  );
  const childrenMap = useMemo(() => getChildrenMap(tree), [tree]);

  const selectedPrompt = useMemo(
    () => buildPrompt(tree, effectiveSelectedId),
    [tree, effectiveSelectedId],
  );
  const mainPrompt = useMemo(() => buildPrompt(tree, tree.mainLeafId), [tree]);
  const cacheStats = useMemo(() => computeConversationCacheStats(tree), [tree]);

  const sharedPrefixCount = useMemo(() => {
    let shared = 0;
    const minLen = Math.min(selectedPrompt.length, mainPrompt.length);
    for (let i = 0; i < minLen; i += 1) {
      if (
        selectedPrompt[i].role === mainPrompt[i].role &&
        JSON.stringify(selectedPrompt[i].content) === JSON.stringify(mainPrompt[i].content)
      ) {
        shared += 1;
      } else {
        break;
      }
    }
    return shared;
  }, [selectedPrompt, mainPrompt]);

  const jumpAction = useMemo(() => {
    if (!open || mainPathIds.has(effectiveSelectedId)) return null;
    try {
      const targetPath = getPathToNode(tree, effectiveSelectedId);
      const mainPath = getMainPath(tree);
      let lcaIdx = 0;
      const minLen = Math.min(targetPath.length, mainPath.length);
      while (lcaIdx + 1 < minLen && targetPath[lcaIdx + 1].id === mainPath[lcaIdx + 1].id) {
        lcaIdx += 1;
      }
      const forkNode = targetPath[lcaIdx];
      const nextChild = targetPath[lcaIdx + 1];
      if (!forkNode || !nextChild) return null;

      const { children } = getForkContinuationChildren(tree, forkNode.id);
      if (children.some((c) => c.id === nextChild.id) && onSwitchForkBranch) {
        return {
          kind: 'switch' as const,
          label: 'Switch Main Here',
          run: () => onSwitchForkBranch(forkNode.id, nextChild.id),
        };
      }
      if (tree.sideBranches[nextChild.id] && onFocusBranch) {
        return {
          kind: 'focus' as const,
          label: 'Focus Margin Card',
          run: () => onFocusBranch(nextChild.id),
        };
      }
    } catch {
      return null;
    }
    return null;
  }, [effectiveSelectedId, mainPathIds, onFocusBranch, onSwitchForkBranch, open, tree]);

  if (!open) return null;

  const promptJson = JSON.stringify(selectedPrompt, null, 2);
  const displayPromptJson = JSON.stringify(
    selectedPrompt.map((msg) =>
      Array.isArray(msg.content)
        ? {
            ...msg,
            content: msg.content.map((part) =>
              part.type === 'image_url' && part.image_url.url.length > 96
                ? {
                    type: 'image_url',
                    image_url: {
                      url: `${part.image_url.url.slice(0, 48)}…(${part.image_url.url.length} chars)`,
                    },
                  }
                : part,
            ),
          }
        : msg,
    ),
    null,
    2,
  );
  const selectedNode = tree.nodes[effectiveSelectedId];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(promptJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  const renderNodeLabel = (node: TreeNode): string => {
    if (node.kind === 'system') return 'System Prompt (Root)';
    if (node.kind === 'side_opening') {
      const q = extractSideOpeningQuestion(node.content);
      return `Side: "${node.anchor?.quote.slice(0, 24) ?? ''}" → ${q.slice(0, 28)}`;
    }
    if (node.kind === 'merge') {
      return `Merge: "${node.mergeMeta?.quote.slice(0, 28) ?? ''}"`;
    }
    const prefix = node.role === 'assistant' ? 'R' : 'U';
    const imgTag = node.images && node.images.length > 0 ? `[${node.images.length} img] ` : '';
    return `${prefix}: ${imgTag}${node.content.replace(/\s+/g, ' ').slice(0, 40) || '(streaming…)'}`;
  };

  const renderTree = (nodeId: NodeId, depth: number) => {
    const node = tree.nodes[nodeId];
    if (!node) return null;
    const children = childrenMap[nodeId] ?? [];
    const isMain = mainPathIds.has(node.id);
    const isMainLeaf = node.id === tree.mainLeafId;
    const isSelected = node.id === effectiveSelectedId;
    const sideMeta = tree.sideBranches[node.id];

    return (
      <div key={node.id} className="tree-branch">
        <button
          type="button"
          className={`tree-node-btn ${isSelected ? 'tree-node-btn--selected' : ''} ${isMain ? 'tree-node-btn--main' : 'tree-node-btn--side'}`}
          style={{ paddingLeft: `${10 + depth * 16}px` }}
          title="Inspect buildPrompt JSON and jump to this node"
          onClick={() => {
            setSelectedNodeId(node.id);
            onSelectNode?.(node.id);
          }}
        >
          <span className={`tree-dot tree-dot--${node.role} tree-dot--${node.kind}`} />
          <span className="tree-node-text">{renderNodeLabel(node)}</span>
          <span className="tree-node-badges">
            {node.id === tree.rootId && <span className="mini-tag">root</span>}
            {isMainLeaf && <span className="mini-tag mini-tag--main">mainLeaf</span>}
            {sideMeta && <span className={`mini-tag mini-tag--${sideMeta.status}`}>{sideMeta.status}</span>}
            {node.telemetry?.cacheHitRate != null && (
              <span className="mini-tag mini-tag--cache">
                {Math.round(node.telemetry.cacheHitRate * 100)}% KV
              </span>
            )}
          </span>
        </button>
        {children.map((child) => renderTree(child.id, depth + 1))}
      </div>
    );
  };

  return (
    <aside
      className={`inspector-drawer ${isDragging ? 'inspector-drawer--resizing' : ''}`}
      style={{ width: `${width}px` }}
      aria-label="Tree and Prompt Inspector"
    >
      {onChangeWidth && (
        <div
          className={`inspector-resize-handle ${isDragging ? 'inspector-resize-handle--active' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Tree Inspector"
          aria-valuemin={INSPECTOR_MIN_WIDTH}
          aria-valuemax={INSPECTOR_MAX_WIDTH}
          aria-valuenow={width}
          tabIndex={0}
          title="Drag to resize Tree Inspector (double-click to reset)"
          onMouseDown={(e) => {
            e.preventDefault();
            dragStateRef.current = { startX: e.clientX, startWidth: width };
            setIsDragging(true);
          }}
          onDoubleClick={() => onChangeWidth(INSPECTOR_DEFAULT_WIDTH)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              onChangeWidth(clampInspectorWidth(width + 24, window.innerWidth));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              onChangeWidth(clampInspectorWidth(width - 24, window.innerWidth));
            } else if (e.key === 'Home') {
              e.preventDefault();
              onChangeWidth(INSPECTOR_DEFAULT_WIDTH);
            }
          }}
        />
      )}
      <div className="inspector-header">
        <div className="inspector-title">
          <GitBranch size={15} />
          <strong>Prefix Tree &amp; Prompt Inspector</strong>
        </div>
        <button type="button" className="icon-btn icon-btn--sm" onClick={onClose} aria-label="Close inspector">
          <X size={15} />
        </button>
      </div>

      <div className="inspector-section">
        <div className="inspector-section-title">
          <span>Conversation Prefix Tree</span>
          <span className="inspector-count">{Object.keys(tree.nodes).length} nodes</span>
        </div>
        {cacheStats.measuredTurns > 0 && cacheStats.overallCacheHitRate != null && (
          <div className="inspector-kv-banner">
            <span>
              KV reuse: <strong>{Math.round(cacheStats.overallCacheHitRate * 100)}%</strong> (
              {cacheStats.totalCachedTokens.toLocaleString()} /{' '}
              {cacheStats.totalPromptTokens.toLocaleString()} tok)
            </span>
            {cacheStats.avgTtftMs != null && (
              <span>
                Avg TTFT: <strong>{cacheStats.avgTtftMs}ms</strong>
              </span>
            )}
          </div>
        )}
        <div className="inspector-tree-scroll">{renderTree(tree.rootId, 0)}</div>
      </div>

      <div className="inspector-section inspector-section--grow">
        <div className="inspector-section-title">
          <span>
            <code>buildPrompt(tree, "{effectiveSelectedId}")</code>
          </span>
          <div className="inspector-section-actions">
            {jumpAction && (
              <button type="button" className="pill-btn pill-btn--xs pill-btn--active" onClick={jumpAction.run}>
                <ArrowUpRight size={12} />
                <span>{jumpAction.label}</span>
              </button>
            )}
            <button type="button" className="pill-btn pill-btn--xs" onClick={() => void handleCopy()}>
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? 'Copied' : 'Copy JSON'}</span>
            </button>
          </div>
        </div>

        <div className="inspector-prefix-summary">
          <span>
            Messages: <strong>{selectedPrompt.length}</strong>
          </span>
          <span>
            Shared byte-identical prefix with <code>mainLeafId</code>:{' '}
            <strong>
              {sharedPrefixCount}/{selectedPrompt.length}
            </strong>{' '}
            msgs
          </span>
          {selectedNode?.reasoningContent && (
            <span className="inspector-excluded-note">reasoningContent excluded ✓</span>
          )}
          {selectedNode?.webActivity && selectedNode.webActivity.length > 0 && (
            <span className="inspector-excluded-note">webActivity excluded ✓</span>
          )}
        </div>

        <pre className="inspector-json">{displayPromptJson}</pre>
      </div>
    </aside>
  );
}
