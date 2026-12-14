import { useMemo, useState } from 'react';
import { ArrowUpRight, Check, Copy, GitBranch, X } from 'lucide-react';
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
  onClose: () => void;
  onSwitchForkBranch?: (forkNodeId: NodeId, targetChildId: NodeId) => void;
  onFocusBranch?: (branchId: BranchId) => void;
  onSelectNode?: (nodeId: NodeId) => void;
}

export function TreeInspectorDrawer({
  open,
  tree,
  onClose,
  onSwitchForkBranch,
  onFocusBranch,
  onSelectNode,
}: TreeInspectorDrawerProps) {
  const [selectedNodeId, setSelectedNodeId] = useState<NodeId>(tree.mainLeafId);
  const [copied, setCopied] = useState(false);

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
    <aside className="inspector-drawer" aria-label="Tree and Prompt Inspector">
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
        </div>

        <pre className="inspector-json">{displayPromptJson}</pre>
      </div>
    </aside>
  );
}
