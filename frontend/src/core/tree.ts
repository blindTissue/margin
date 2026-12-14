import type {
  BranchId,
  ChatContentPart,
  ChatMessage,
  ConversationTree,
  ImageAttachment,
  MergeMeta,
  NodeId,
  SideBranchMeta,
  TextAnchor,
  TreeNode,
  TurnTelemetry,
  WebActivityEvent,
} from './types';

export const DEFAULT_SYSTEM_PROMPT =
  'You are a clear, thorough, and precise technical assistant. Format explanations cleanly using Markdown when helpful.';

export const MERGE_CONDENSE_THRESHOLD = 150;

export const CONDENSE_PROMPT =
  'Distill the key conclusion from this side-comment discussion into a concise 1–2 sentence takeaway that can be appended to the main conversation. Return only the takeaway sentences with no preamble.';

const SIDE_QUESTION_MARKER = '\n\nQuestion:\n';

let idCounter = 0;

export function createId(prefix: string): string {
  idCounter += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}_${idCounter}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${idCounter}`;
}

function freezeNode(node: TreeNode): TreeNode {
  if (node.status === 'streaming') {
    return node;
  }
  if (node.anchor) {
    Object.freeze(node.anchor);
  }
  if (node.images) {
    for (const img of node.images) {
      Object.freeze(img);
    }
    Object.freeze(node.images);
  }
  if (node.webActivity) {
    for (const ev of node.webActivity) {
      if (ev.results) {
        for (const src of ev.results) {
          Object.freeze(src);
        }
        Object.freeze(ev.results);
      }
      Object.freeze(ev);
    }
    Object.freeze(node.webActivity);
  }
  if (node.telemetry) {
    Object.freeze(node.telemetry);
  }
  if (node.mergeMeta) {
    Object.freeze(node.mergeMeta);
  }
  return Object.freeze(node);
}

export function createConversationTree(options?: {
  id?: string;
  title?: string;
  systemPrompt?: string;
  now?: number;
}): ConversationTree {
  const now = options?.now ?? Date.now();
  const rootId = createId('root');
  const rootNode = freezeNode({
    id: rootId,
    parentId: null,
    role: 'system',
    kind: 'system',
    content: options?.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
    status: 'final',
    createdAt: now,
  });

  return {
    id: options?.id ?? createId('conv'),
    title: options?.title ?? 'New Conversation',
    createdAt: now,
    updatedAt: now,
    rootId,
    mainLeafId: rootId,
    nodes: { [rootId]: rootNode },
    sideBranches: {},
    lastLeafByChild: {},
  };
}

export function getPathToNode(tree: ConversationTree, leafId: NodeId): TreeNode[] {
  const path: TreeNode[] = [];
  const visited = new Set<NodeId>();
  let currentId: NodeId | null = leafId;

  while (currentId !== null) {
    if (visited.has(currentId)) {
      throw new Error(`Cycle detected in conversation tree at node ${currentId}`);
    }
    visited.add(currentId);
    const node: TreeNode | undefined = tree.nodes[currentId];
    if (!node) {
      throw new Error(`Node ${currentId} not found in conversation tree`);
    }
    path.push(node);
    currentId = node.parentId;
  }

  path.reverse();
  if (path.length === 0 || path[0].id !== tree.rootId) {
    throw new Error(`Path to ${leafId} does not originate at rootId ${tree.rootId}`);
  }
  return path;
}

export function getMainPath(tree: ConversationTree): TreeNode[] {
  return getPathToNode(tree, tree.mainLeafId);
}

/**
 * Pure 1:1 path serialization from rootId to leafId.
 * Strictly excludes reasoningContent so KV prefix hashes stay deterministic.
 * Serializes user nodes with attached images as OpenAI multimodal content parts.
 */
export function buildPrompt(tree: ConversationTree, leafId: NodeId): ChatMessage[] {
  return getPathToNode(tree, leafId).map((node) => {
    if (node.role === 'user' && node.images && node.images.length > 0) {
      const parts: ChatContentPart[] = node.images.map((img) => ({
        type: 'image_url',
        image_url: { url: img.dataUrl },
      }));
      if (node.content) {
        parts.push({ type: 'text', text: node.content });
      }
      return {
        role: node.role,
        content: parts,
      };
    }
    return {
      role: node.role,
      content: node.content,
    };
  });
}

export function getChatMessageText(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  return content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

export function formatSideOpeningPrompt(anchor: TextAnchor, question: string): string {
  const cleanQuote = anchor.quote.trim();
  const contextSnippet = `${anchor.prefix ? '...' : ''}${anchor.prefix}«${cleanQuote}»${anchor.suffix}${anchor.suffix ? '...' : ''}`;
  return [
    '[Side comment on highlighted passage]',
    `Context: "${contextSnippet}"`,
    `Highlighted text: "${cleanQuote}"`,
    'Answer concisely and directly with respect to this highlighted passage.',
    '',
    'Question:',
    question.trim(),
  ].join('\n');
}

export function extractSideOpeningQuestion(content: string): string {
  const markerIdx = content.indexOf(SIDE_QUESTION_MARKER);
  if (markerIdx >= 0) {
    return content.slice(markerIdx + SIDE_QUESTION_MARKER.length).trim();
  }
  return content;
}

export function formatMergeContent(quote: string, takeaway: string): string {
  const compactQuote = quote.replace(/\s+/g, ' ').trim();
  const cleanTakeaway = takeaway.trim();
  return `[Side-note takeaway on "${compactQuote}"]: ${cleanTakeaway}`;
}

function updateMainLastLeafMap(
  tree: ConversationTree,
  newMainLeafId: NodeId,
): Record<NodeId, NodeId> {
  const updated = { ...tree.lastLeafByChild };
  const path = getPathToNode({ ...tree, mainLeafId: newMainLeafId }, newMainLeafId);
  for (let i = 1; i < path.length; i += 1) {
    const childId = path[i].id;
    if (childId in updated) {
      updated[childId] = newMainLeafId;
    }
  }
  return updated;
}

function deriveTitle(existingTitle: string, userMessage: string): string {
  if (existingTitle && existingTitle !== 'New Conversation') {
    return existingTitle;
  }
  const clean = userMessage.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Conversation';
  return clean.length > 52 ? `${clean.slice(0, 51)}…` : clean;
}

export function appendMainUserTurn(
  tree: ConversationTree,
  content: string,
  now: number = Date.now(),
  images?: ImageAttachment[],
): { tree: ConversationTree; node: TreeNode } {
  const cleanImages = images && images.length > 0 ? images.map((img) => ({ ...img })) : undefined;
  const trimmed = content.trim();
  const node = freezeNode({
    id: createId('msg'),
    parentId: tree.mainLeafId,
    role: 'user',
    kind: 'message',
    content: trimmed,
    images: cleanImages,
    status: 'final',
    createdAt: now,
  });

  const titleSeed = trimmed || (cleanImages ? `Image: ${cleanImages[0].name}` : '');
  const nextNodes = { ...tree.nodes, [node.id]: node };
  const draftTree: ConversationTree = {
    ...tree,
    title: deriveTitle(tree.title, titleSeed),
    updatedAt: now,
    mainLeafId: node.id,
    nodes: nextNodes,
  };

  return {
    node,
    tree: {
      ...draftTree,
      lastLeafByChild: updateMainLastLeafMap(draftTree, node.id),
    },
  };
}

export function startAssistantTurn(
  tree: ConversationTree,
  options: {
    parentId: NodeId;
    branchId?: BranchId; // Omit for main thread
    now?: number;
  },
): { tree: ConversationTree; node: TreeNode } {
  const now = options.now ?? Date.now();
  const node: TreeNode = {
    id: createId('asst'),
    parentId: options.parentId,
    role: 'assistant',
    kind: 'message',
    content: '',
    reasoningContent: '',
    status: 'streaming',
    createdAt: now,
  };

  const nextNodes = { ...tree.nodes, [node.id]: node };

  if (options.branchId) {
    const branch = tree.sideBranches[options.branchId];
    if (!branch) {
      throw new Error(`Side branch ${options.branchId} not found`);
    }
    const nextBranch: SideBranchMeta = {
      ...branch,
      leafId: node.id,
    };
    return {
      node,
      tree: {
        ...tree,
        updatedAt: now,
        nodes: nextNodes,
        sideBranches: {
          ...tree.sideBranches,
          [options.branchId]: nextBranch,
        },
      },
    };
  }

  const draftTree: ConversationTree = {
    ...tree,
    updatedAt: now,
    mainLeafId: node.id,
    nodes: nextNodes,
  };
  return {
    node,
    tree: {
      ...draftTree,
      lastLeafByChild: updateMainLastLeafMap(draftTree, node.id),
    },
  };
}

export function updateStreamingAssistantNode(
  tree: ConversationTree,
  nodeId: NodeId,
  patch: { contentDelta?: string; reasoningDelta?: string; webEvent?: WebActivityEvent },
  now: number = Date.now(),
): ConversationTree {
  const existing = tree.nodes[nodeId];
  if (!existing) {
    throw new Error(`Node ${nodeId} not found`);
  }
  if (existing.status !== 'streaming') {
    throw new Error(
      `Invariant violation: cannot mutate finalized node ${nodeId} (status=${existing.status})`,
    );
  }

  let nextWebActivity = existing.webActivity;
  if (patch.webEvent) {
    const incoming = patch.webEvent;
    const prevList = existing.webActivity ? [...existing.webActivity] : [];
    const idx = prevList.findIndex((item) => item.id === incoming.id);
    if (idx >= 0) {
      prevList[idx] = { ...prevList[idx], ...incoming };
    } else {
      prevList.push(incoming);
    }
    nextWebActivity = prevList;
  }

  const updatedNode: TreeNode = {
    ...existing,
    content: existing.content + (patch.contentDelta ?? ''),
    reasoningContent: (existing.reasoningContent ?? '') + (patch.reasoningDelta ?? ''),
    webActivity: nextWebActivity,
  };

  return {
    ...tree,
    updatedAt: now,
    nodes: {
      ...tree.nodes,
      [nodeId]: updatedNode,
    },
  };
}

export function finalizeAssistantNode(
  tree: ConversationTree,
  nodeId: NodeId,
  options: {
    status: 'final' | 'stopped' | 'error';
    telemetry?: TurnTelemetry;
    errorFallbackContent?: string;
    now?: number;
  },
): ConversationTree {
  const existing = tree.nodes[nodeId];
  if (!existing) {
    throw new Error(`Node ${nodeId} not found`);
  }
  if (existing.status !== 'streaming') {
    throw new Error(
      `Invariant violation: node ${nodeId} is already finalized (status=${existing.status})`,
    );
  }

  const finalContent =
    existing.content || (options.status === 'error' ? options.errorFallbackContent ?? '' : '');

  const finalWebActivity =
    existing.webActivity && existing.webActivity.length > 0
      ? existing.webActivity.map((ev) =>
          ev.status === 'running'
            ? { ...ev, status: 'error' as const, error: ev.error ?? 'Stopped before completion' }
            : ev,
        )
      : undefined;

  const finalized = freezeNode({
    ...existing,
    content: finalContent,
    reasoningContent: existing.reasoningContent || undefined,
    webActivity: finalWebActivity,
    status: options.status,
    telemetry: options.telemetry,
  });

  return {
    ...tree,
    updatedAt: options.now ?? Date.now(),
    nodes: {
      ...tree.nodes,
      [nodeId]: finalized,
    },
  };
}

export function createSideBranch(
  tree: ConversationTree,
  anchorNodeId: NodeId,
  anchor: TextAnchor,
  question: string,
  now: number = Date.now(),
  images?: ImageAttachment[],
): { tree: ConversationTree; branch: SideBranchMeta; openingNode: TreeNode } {
  const anchorNode = tree.nodes[anchorNodeId];
  if (!anchorNode) {
    throw new Error(`Anchor node ${anchorNodeId} not found`);
  }
  if (anchorNode.role !== 'assistant') {
    throw new Error('Side branches can only anchor on assistant messages');
  }
  if (anchorNode.status !== 'final' && anchorNode.status !== 'stopped') {
    throw new Error('Cannot branch from an assistant message that is not finalized');
  }

  const mainIds = new Set(getMainPath(tree).map((n) => n.id));
  if (!mainIds.has(anchorNodeId)) {
    throw new Error('Side branches can only anchor on finalized assistant messages on the active main path');
  }

  const cleanImages = images && images.length > 0 ? images.map((img) => ({ ...img })) : undefined;
  const openingNode = freezeNode({
    id: createId('side'),
    parentId: anchorNodeId,
    role: 'user',
    kind: 'side_opening',
    content: formatSideOpeningPrompt(
      anchor,
      question.trim() || (cleanImages ? 'Please analyze the attached image(s) in this context.' : ''),
    ),
    images: cleanImages,
    anchor: { ...anchor },
    status: 'final',
    createdAt: now,
  });

  const branch: SideBranchMeta = {
    id: openingNode.id,
    anchorNodeId,
    openingNodeId: openingNode.id,
    leafId: openingNode.id,
    status: 'open',
  };

  return {
    openingNode,
    branch,
    tree: {
      ...tree,
      updatedAt: now,
      nodes: {
        ...tree.nodes,
        [openingNode.id]: openingNode,
      },
      sideBranches: {
        ...tree.sideBranches,
        [branch.id]: branch,
      },
    },
  };
}

export function appendSideUserTurn(
  tree: ConversationTree,
  branchId: BranchId,
  content: string,
  now: number = Date.now(),
  images?: ImageAttachment[],
): { tree: ConversationTree; node: TreeNode } {
  const branch = tree.sideBranches[branchId];
  if (!branch) {
    throw new Error(`Side branch ${branchId} not found`);
  }

  const cleanImages = images && images.length > 0 ? images.map((img) => ({ ...img })) : undefined;
  const node = freezeNode({
    id: createId('smsg'),
    parentId: branch.leafId,
    role: 'user',
    kind: 'message',
    content: content.trim(),
    images: cleanImages,
    status: 'final',
    createdAt: now,
  });

  return {
    node,
    tree: {
      ...tree,
      updatedAt: now,
      nodes: {
        ...tree.nodes,
        [node.id]: node,
      },
      sideBranches: {
        ...tree.sideBranches,
        [branchId]: {
          ...branch,
          leafId: node.id,
          status: branch.status === 'resolved' ? 'open' : branch.status,
        },
      },
    },
  };
}

export function setSideBranchStatus(
  tree: ConversationTree,
  branchId: BranchId,
  status: SideBranchMeta['status'],
  now: number = Date.now(),
): ConversationTree {
  const branch = tree.sideBranches[branchId];
  if (!branch) {
    throw new Error(`Side branch ${branchId} not found`);
  }
  return {
    ...tree,
    updatedAt: now,
    sideBranches: {
      ...tree.sideBranches,
      [branchId]: {
        ...branch,
        status,
      },
    },
  };
}

export function getSideBranchNodes(tree: ConversationTree, branchId: BranchId): TreeNode[] {
  const branch = tree.sideBranches[branchId];
  if (!branch) return [];
  const fullPath = getPathToNode(tree, branch.leafId);
  const anchorIndex = fullPath.findIndex((n) => n.id === branch.anchorNodeId);
  if (anchorIndex < 0) return [];
  return fullPath.slice(anchorIndex + 1);
}

/**
 * Measures side-branch delta tokens excluding the shared [Root .. R_k] prefix.
 * Uses actual SGLang completion_tokens for assistant turns when present,
 * and Math.ceil(chars / 4) for user turns (or fallback).
 */
export function computeSideBranchDeltaTokens(tree: ConversationTree, branchId: BranchId): number {
  const deltaNodes = getSideBranchNodes(tree, branchId);
  let total = 0;
  for (const node of deltaNodes) {
    if (node.role === 'assistant' && node.telemetry?.completionTokens != null) {
      total += node.telemetry.completionTokens;
    } else {
      total += Math.ceil(node.content.length / 4);
    }
  }
  return total;
}

export function getLastAssistantInSideBranch(
  tree: ConversationTree,
  branchId: BranchId,
): TreeNode | null {
  const deltaNodes = getSideBranchNodes(tree, branchId);
  for (let i = deltaNodes.length - 1; i >= 0; i -= 1) {
    const node = deltaNodes[i];
    if (node.role === 'assistant' && (node.status === 'final' || node.status === 'stopped')) {
      return node;
    }
  }
  return null;
}

export function commitMergeToMain(
  tree: ConversationTree,
  options: {
    branchId: BranchId;
    takeaway: string;
    condensed: boolean;
    deltaTokens: number;
    condenseTelemetry?: TurnTelemetry;
    now?: number;
  },
): { tree: ConversationTree; mergeNode: TreeNode } {
  const now = options.now ?? Date.now();
  const branch = tree.sideBranches[options.branchId];
  if (!branch) {
    throw new Error(`Side branch ${options.branchId} not found`);
  }

  const openingNode = tree.nodes[branch.openingNodeId];
  const quote = openingNode?.anchor?.quote ?? '';
  const mergeMeta: MergeMeta = {
    sourceBranchId: branch.id,
    sourceLeafId: branch.leafId,
    sourceAnchorNodeId: branch.anchorNodeId,
    quote,
    condensed: options.condensed,
    deltaTokens: options.deltaTokens,
    condenseTelemetry: options.condenseTelemetry,
  };

  const mergeNode = freezeNode({
    id: createId('merge'),
    parentId: tree.mainLeafId,
    role: 'user',
    kind: 'merge',
    content: formatMergeContent(quote, options.takeaway),
    mergeMeta,
    status: 'final',
    createdAt: now,
  });

  const draftTree: ConversationTree = {
    ...tree,
    updatedAt: now,
    mainLeafId: mergeNode.id,
    nodes: {
      ...tree.nodes,
      [mergeNode.id]: mergeNode,
    },
    sideBranches: {
      ...tree.sideBranches,
      [branch.id]: {
        ...branch,
        status: 'merged',
        mergedNodeId: mergeNode.id,
      },
    },
  };

  return {
    mergeNode,
    tree: {
      ...draftTree,
      lastLeafByChild: updateMainLastLeafMap(draftTree, mergeNode.id),
    },
  };
}

function findDeepestLeaf(tree: ConversationTree, startNodeId: NodeId): NodeId {
  const childrenByParent = new Map<NodeId, TreeNode[]>();
  for (const node of Object.values(tree.nodes)) {
    if (!node.parentId) continue;
    const list = childrenByParent.get(node.parentId);
    if (list) list.push(node);
    else childrenByParent.set(node.parentId, [node]);
  }

  let current = startNodeId;
  while (true) {
    const kids = childrenByParent.get(current);
    if (!kids || kids.length === 0) break;
    // Prefer non-side-opening continuation children if multiple exist
    const sorted = [...kids].sort((a, b) => a.createdAt - b.createdAt);
    const next = sorted.find((c) => c.kind !== 'side_opening') ?? sorted[0];
    current = next.id;
  }
  return current;
}

/**
 * Zero-cost O(1) pointer swap promoting a side branch to become the active main thread.
 * Zero LLM calls and zero mutations to any existing TreeNode.
 */
export function promoteToMain(
  tree: ConversationTree,
  branchId: BranchId,
  now: number = Date.now(),
): ConversationTree {
  const branch = tree.sideBranches[branchId];
  if (!branch) {
    throw new Error(`Side branch ${branchId} not found`);
  }

  const mainPath = getMainPath(tree);
  const anchorIdx = mainPath.findIndex((n) => n.id === branch.anchorNodeId);
  const nextLastLeafByChild = { ...tree.lastLeafByChild };

  if (anchorIdx >= 0 && anchorIdx < mainPath.length - 1) {
    const oldContinuationRootId = mainPath[anchorIdx + 1].id;
    if (oldContinuationRootId !== branch.openingNodeId) {
      nextLastLeafByChild[oldContinuationRootId] = tree.mainLeafId;
    }
  }

  const targetLeafId = nextLastLeafByChild[branch.openingNodeId] ?? branch.leafId;
  nextLastLeafByChild[branch.openingNodeId] = targetLeafId;

  return {
    ...tree,
    updatedAt: now,
    mainLeafId: targetLeafId,
    sideBranches: {
      ...tree.sideBranches,
      [branch.id]: {
        ...branch,
        status: 'promoted',
      },
    },
    lastLeafByChild: nextLastLeafByChild,
  };
}

/**
 * O(1) lossless switch between continuation branches forked at forkNodeId.
 */
export function switchMainBranch(
  tree: ConversationTree,
  forkNodeId: NodeId,
  targetChildId: NodeId,
  now: number = Date.now(),
): ConversationTree {
  const targetChild = tree.nodes[targetChildId];
  if (!targetChild || targetChild.parentId !== forkNodeId) {
    throw new Error(`Node ${targetChildId} is not a child of fork node ${forkNodeId}`);
  }

  const mainPath = getMainPath(tree);
  const forkIdx = mainPath.findIndex((n) => n.id === forkNodeId);
  const nextLastLeafByChild = { ...tree.lastLeafByChild };

  if (forkIdx >= 0 && forkIdx < mainPath.length - 1) {
    const activeChildId = mainPath[forkIdx + 1].id;
    if (activeChildId === targetChildId) {
      return tree;
    }
    nextLastLeafByChild[activeChildId] = tree.mainLeafId;
  }

  const targetLeafId =
    nextLastLeafByChild[targetChildId] ??
    tree.sideBranches[targetChildId]?.leafId ??
    findDeepestLeaf(tree, targetChildId);

  nextLastLeafByChild[targetChildId] = targetLeafId;

  return {
    ...tree,
    updatedAt: now,
    mainLeafId: targetLeafId,
    lastLeafByChild: nextLastLeafByChild,
  };
}

/**
 * Returns continuation children of a fork node R_k on the active main path
 * (demoted main continuations + promoted branches + active main child).
 */
export function getForkContinuationChildren(
  tree: ConversationTree,
  forkNodeId: NodeId,
): { children: TreeNode[]; activeChildId: NodeId | null } {
  const mainPath = getMainPath(tree);
  const forkIdx = mainPath.findIndex((n) => n.id === forkNodeId);
  const activeChildId =
    forkIdx >= 0 && forkIdx < mainPath.length - 1 ? mainPath[forkIdx + 1].id : null;

  const children = Object.values(tree.nodes)
    .filter((node) => {
      if (node.parentId !== forkNodeId) return false;
      if (node.id === activeChildId) return true;
      if (node.id in tree.lastLeafByChild) return true;
      if (node.kind !== 'side_opening') return true;
      if (tree.sideBranches[node.id]?.status === 'promoted') return true;
      return false;
    })
    .sort((a, b) => a.createdAt - b.createdAt);

  return { children, activeChildId };
}

export function renameConversation(
  tree: ConversationTree,
  title: string,
  now: number = Date.now(),
): ConversationTree {
  const clean = title.replace(/\s+/g, ' ').trim();
  if (!clean || clean === tree.title) return tree;
  return {
    ...tree,
    title: clean.slice(0, 80),
    updatedAt: now,
  };
}

/**
 * Updates the root system prompt ONLY before any conversation turns exist (1-node tree).
 * Once any user/assistant turn has been added, rootId is permanently frozen to preserve KV prefixes.
 */
export function updateRootSystemPrompt(
  tree: ConversationTree,
  systemPrompt: string,
  now: number = Date.now(),
): ConversationTree {
  if (Object.keys(tree.nodes).length > 1) {
    throw new Error(
      'Invariant violation: cannot modify root system prompt after conversation turns exist',
    );
  }
  const root = tree.nodes[tree.rootId];
  if (!root) {
    throw new Error(`Root node ${tree.rootId} not found`);
  }
  const clean = systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT;
  if (clean === root.content) return tree;

  const updatedRoot = freezeNode({
    ...root,
    content: clean,
  });
  return {
    ...tree,
    updatedAt: now,
    nodes: {
      ...tree.nodes,
      [tree.rootId]: updatedRoot,
    },
  };
}

/**
 * Exports the active main path along with anchored margin comments and consulted web sources
 * as a clean, human-readable Markdown document.
 */
export function exportConversationToMarkdown(tree: ConversationTree): string {
  const mainPath = getMainPath(tree);
  const mainIds = new Set(mainPath.map((n) => n.id));
  const lines: string[] = [`# ${tree.title}`, ''];

  const rootNode = tree.nodes[tree.rootId];
  if (rootNode && rootNode.content !== DEFAULT_SYSTEM_PROMPT) {
    lines.push(`> **System Prompt:** ${rootNode.content.replace(/\n+/g, ' ')}`, '');
  }

  for (const node of mainPath) {
    if (node.kind === 'system') continue;

    if (node.kind === 'merge') {
      const meta = node.mergeMeta;
      const body = node.content.replace(/^\[Side-note takeaway on "[^"]*"\]:\s*/, '');
      lines.push(
        `> **Merged Side-Note Takeaway**${meta?.quote ? ` *(on “${meta.quote}”)*` : ''}: ${body}`,
        '',
      );
      continue;
    }

    if (node.role === 'user') {
      const display =
        node.kind === 'side_opening' ? extractSideOpeningQuestion(node.content) : node.content;
      lines.push('## You', '');
      if (node.kind === 'side_opening' && node.anchor?.quote) {
        lines.push(`> *Promoted side thread on:* “${node.anchor.quote}”`, '');
      }
      if (display) {
        lines.push(display, '');
      }
      continue;
    }

    // Assistant turn
    lines.push('## Assistant', '');
    if (node.content) {
      lines.push(node.content, '');
    }

    // Deduplicated web sources consulted during this reply
    if (node.webActivity && node.webActivity.length > 0) {
      const seenUrls = new Set<string>();
      const sources: Array<{ title: string; url: string }> = [];
      for (const ev of node.webActivity) {
        if (ev.type === 'fetch_url' && ev.url && ev.status === 'done' && !seenUrls.has(ev.url)) {
          seenUrls.add(ev.url);
          sources.push({ title: ev.title || ev.url, url: ev.url });
        }
        if (ev.type === 'web_search' && ev.results) {
          for (const r of ev.results) {
            if (r.url && !seenUrls.has(r.url)) {
              seenUrls.add(r.url);
              sources.push({ title: r.title || r.url, url: r.url });
            }
          }
        }
      }
      if (sources.length > 0) {
        lines.push('**Sources:**');
        for (const src of sources) {
          lines.push(`- [${src.title}](${src.url})`);
        }
        lines.push('');
      }
    }

    // Anchored margin notes for this assistant reply (excluding promoted main continuations)
    const anchoredBranches = Object.values(tree.sideBranches)
      .filter(
        (b) =>
          b.anchorNodeId === node.id &&
          !mainIds.has(b.openingNodeId) &&
          b.status !== 'promoted',
      )
      .sort(
        (a, b) =>
          (tree.nodes[a.openingNodeId]?.anchor?.textStart ?? 0) -
          (tree.nodes[b.openingNodeId]?.anchor?.textStart ?? 0),
      );

    if (anchoredBranches.length > 0) {
      lines.push('### Margin Notes', '');
      for (const branch of anchoredBranches) {
        const opening = tree.nodes[branch.openingNodeId];
        const quote = opening?.anchor?.quote ?? '';
        lines.push(`- **“${quote}”** *(${branch.status})*`);
        const turns = getSideBranchNodes(tree, branch.id);
        for (const turn of turns) {
          const text =
            turn.kind === 'side_opening'
              ? extractSideOpeningQuestion(turn.content)
              : turn.content;
          if (!text) continue;
          const speaker = turn.role === 'user' ? 'Q' : 'A';
          lines.push(`  - **${speaker}:** ${text.replace(/\n+/g, ' ')}`);
        }
      }
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

export interface ConversationCacheStats {
  measuredTurns: number;
  totalPromptTokens: number;
  totalCachedTokens: number;
  overallCacheHitRate: number | null;
  avgTtftMs: number | null;
}

export function computeConversationCacheStats(tree: ConversationTree): ConversationCacheStats {
  let measuredTurns = 0;
  let totalPromptTokens = 0;
  let totalCachedTokens = 0;
  let ttftSum = 0;
  let ttftCount = 0;

  const collectTelemetry = (t?: TurnTelemetry) => {
    if (!t) return;
    if (t.promptTokens != null && t.promptTokens > 0 && t.cachedTokens != null) {
      measuredTurns += 1;
      totalPromptTokens += t.promptTokens;
      totalCachedTokens += t.cachedTokens;
    }
    if (t.ttftMs != null) {
      ttftSum += t.ttftMs;
      ttftCount += 1;
    }
  };

  for (const node of Object.values(tree.nodes)) {
    if (node.role === 'assistant' && node.status !== 'streaming') {
      collectTelemetry(node.telemetry);
    }
    if (node.kind === 'merge' && node.mergeMeta?.condenseTelemetry) {
      collectTelemetry(node.mergeMeta.condenseTelemetry);
    }
  }

  return {
    measuredTurns,
    totalPromptTokens,
    totalCachedTokens,
    overallCacheHitRate:
      totalPromptTokens > 0 ? Math.max(0, Math.min(1, totalCachedTokens / totalPromptTokens)) : null,
    avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
  };
}

/**
 * Non-destructive Edit & Fork of a user turn U_k on the active main path.
 * Creates a brand-new immutable sibling user node under U_k.parentId while preserving
 * the entire previous continuation in lastLeafByChild[targetUserNodeId].
 * Zero mutations to any existing TreeNode; [Root .. U_k.parentId] stays byte-identical.
 */
export function forkUserTurn(
  tree: ConversationTree,
  targetUserNodeId: NodeId,
  content: string,
  now: number = Date.now(),
  images?: ImageAttachment[],
): { tree: ConversationTree; node: TreeNode; forkParentId: NodeId } {
  const target = tree.nodes[targetUserNodeId];
  if (!target) {
    throw new Error(`User node ${targetUserNodeId} not found`);
  }
  if (target.role !== 'user' || target.kind !== 'message') {
    throw new Error('Only regular user message turns can be edited and forked');
  }
  if (!target.parentId) {
    throw new Error('Cannot fork a node without a parent');
  }

  const mainPath = getMainPath(tree);
  if (!mainPath.some((n) => n.id === targetUserNodeId)) {
    throw new Error('Can only edit and fork user turns on the active main path');
  }

  const cleanImages = images && images.length > 0 ? images.map((img) => ({ ...img })) : undefined;
  const trimmed = content.trim();
  const node = freezeNode({
    id: createId('msg'),
    parentId: target.parentId,
    role: 'user',
    kind: 'message',
    content: trimmed,
    images: cleanImages,
    status: 'final',
    createdAt: now,
  });

  const nextLastLeafByChild: Record<NodeId, NodeId> = {
    ...tree.lastLeafByChild,
    [targetUserNodeId]: tree.mainLeafId,
    [node.id]: node.id,
  };

  const draftTree: ConversationTree = {
    ...tree,
    updatedAt: now,
    mainLeafId: node.id,
    nodes: {
      ...tree.nodes,
      [node.id]: node,
    },
    lastLeafByChild: nextLastLeafByChild,
  };

  return {
    node,
    forkParentId: target.parentId,
    tree: {
      ...draftTree,
      lastLeafByChild: updateMainLastLeafMap(draftTree, node.id),
    },
  };
}

/**
 * Non-destructive Regenerate of an assistant reply R_k on the active main path.
 * Creates a brand-new sibling streaming assistant node under R_k.parentId (U_k),
 * preserving R_k and any downstream turns in lastLeafByChild[targetAssistantNodeId].
 * Prompt [Root .. U_k] is 100% byte-identical for near-100% KV-prefix cache reuse.
 */
export function regenerateAssistantTurn(
  tree: ConversationTree,
  targetAssistantNodeId: NodeId,
  now: number = Date.now(),
): { tree: ConversationTree; node: TreeNode; promptParentId: NodeId } {
  const target = tree.nodes[targetAssistantNodeId];
  if (!target) {
    throw new Error(`Assistant node ${targetAssistantNodeId} not found`);
  }
  if (target.role !== 'assistant') {
    throw new Error('Only assistant turns can be regenerated');
  }
  if (target.status === 'streaming') {
    throw new Error('Cannot regenerate an assistant turn while it is still streaming');
  }
  if (!target.parentId) {
    throw new Error('Cannot regenerate a node without a parent');
  }

  const mainPath = getMainPath(tree);
  if (!mainPath.some((n) => n.id === targetAssistantNodeId)) {
    throw new Error('Can only regenerate assistant turns on the active main path');
  }

  const node: TreeNode = {
    id: createId('asst'),
    parentId: target.parentId,
    role: 'assistant',
    kind: 'message',
    content: '',
    reasoningContent: '',
    status: 'streaming',
    createdAt: now,
  };

  const nextLastLeafByChild: Record<NodeId, NodeId> = {
    ...tree.lastLeafByChild,
    [targetAssistantNodeId]: tree.mainLeafId,
    [node.id]: node.id,
  };

  const draftTree: ConversationTree = {
    ...tree,
    updatedAt: now,
    mainLeafId: node.id,
    nodes: {
      ...tree.nodes,
      [node.id]: node,
    },
    lastLeafByChild: nextLastLeafByChild,
  };

  return {
    node,
    promptParentId: target.parentId,
    tree: {
      ...draftTree,
      lastLeafByChild: updateMainLastLeafMap(draftTree, node.id),
    },
  };
}

/**
 * Non-destructive Branch-from-Here off any finalized assistant reply R_k on the active main path.
 * Appends a new user turn directly under R_k while saving any existing continuation after R_k
 * in lastLeafByChild so both paths remain switchable in O(1).
 */
export function forkFromAssistantTurn(
  tree: ConversationTree,
  anchorAssistantNodeId: NodeId,
  content: string,
  now: number = Date.now(),
  images?: ImageAttachment[],
): { tree: ConversationTree; node: TreeNode } {
  const anchor = tree.nodes[anchorAssistantNodeId];
  if (!anchor) {
    throw new Error(`Assistant node ${anchorAssistantNodeId} not found`);
  }
  if (anchor.role !== 'assistant') {
    throw new Error('Can only branch a new continuation from an assistant reply');
  }
  if (anchor.status !== 'final' && anchor.status !== 'stopped') {
    throw new Error('Cannot branch from an assistant message that is not finalized');
  }

  const mainPath = getMainPath(tree);
  const anchorIdx = mainPath.findIndex((n) => n.id === anchorAssistantNodeId);
  if (anchorIdx < 0) {
    throw new Error('Can only branch from an assistant reply on the active main path');
  }

  const cleanImages = images && images.length > 0 ? images.map((img) => ({ ...img })) : undefined;
  const trimmed = content.trim();
  const node = freezeNode({
    id: createId('msg'),
    parentId: anchorAssistantNodeId,
    role: 'user',
    kind: 'message',
    content: trimmed,
    images: cleanImages,
    status: 'final',
    createdAt: now,
  });

  const nextLastLeafByChild: Record<NodeId, NodeId> = {
    ...tree.lastLeafByChild,
    [node.id]: node.id,
  };

  if (anchorIdx < mainPath.length - 1) {
    const oldNextChildId = mainPath[anchorIdx + 1].id;
    nextLastLeafByChild[oldNextChildId] = tree.mainLeafId;
  }

  const draftTree: ConversationTree = {
    ...tree,
    updatedAt: now,
    mainLeafId: node.id,
    nodes: {
      ...tree.nodes,
      [node.id]: node,
    },
    lastLeafByChild: nextLastLeafByChild,
  };

  return {
    node,
    tree: {
      ...draftTree,
      lastLeafByChild: updateMainLastLeafMap(draftTree, node.id),
    },
  };
}

export type NodeNavigationTarget =
  | { kind: 'root'; targetNodeId: NodeId; requiredMainNodeId: NodeId }
  | { kind: 'main'; targetNodeId: NodeId; requiredMainNodeId: NodeId }
  | { kind: 'side'; targetNodeId: NodeId; branchId: BranchId; requiredMainNodeId: NodeId };

/**
 * Classifies any node in ConversationTree as a root, main-path/forked-continuation,
 * or non-promoted side-branch target, along with the ancestor node that must be on
 * the active main path for it to be rendered.
 */
export function resolveNodeNavigation(
  tree: ConversationTree,
  targetNodeId: NodeId,
): NodeNavigationTarget {
  if (!tree.nodes[targetNodeId]) {
    throw new Error(`Node ${targetNodeId} not found in conversation tree`);
  }
  if (targetNodeId === tree.rootId) {
    return {
      kind: 'root',
      targetNodeId,
      requiredMainNodeId: tree.rootId,
    };
  }

  const path = getPathToNode(tree, targetNodeId);
  for (const node of path) {
    if (node.kind === 'side_opening') {
      const branch = tree.sideBranches[node.id];
      if (branch && branch.status !== 'promoted') {
        return {
          kind: 'side',
          targetNodeId,
          branchId: branch.id,
          requiredMainNodeId: branch.anchorNodeId,
        };
      }
    }
  }

  return {
    kind: 'main',
    targetNodeId,
    requiredMainNodeId: targetNodeId,
  };
}

/**
 * Performs O(1) lossless pointer swaps along every fork point on [rootId .. requiredMainNodeId]
 * so requiredMainNodeId lies on the active main path. Never mutates any TreeNode.
 */
export function switchMainPathToIncludeNode(
  tree: ConversationTree,
  requiredMainNodeId: NodeId,
  now: number = Date.now(),
): ConversationTree {
  if (!tree.nodes[requiredMainNodeId]) {
    throw new Error(`Node ${requiredMainNodeId} not found in conversation tree`);
  }
  if (requiredMainNodeId === tree.rootId) {
    return tree;
  }

  const targetPath = getPathToNode(tree, requiredMainNodeId);
  let current = tree;

  for (let i = 0; i < targetPath.length - 1; i += 1) {
    const forkNodeId = targetPath[i].id;
    const desiredChildId = targetPath[i + 1].id;
    const mainPath = getMainPath(current);
    if (mainPath[i + 1]?.id !== desiredChildId) {
      current = switchMainBranch(current, forkNodeId, desiredChildId, now);
    }
  }

  return current;
}

export function getChildrenMap(tree: ConversationTree): Record<NodeId, TreeNode[]> {
  const map: Record<NodeId, TreeNode[]> = {};
  for (const node of Object.values(tree.nodes)) {
    if (!node.parentId) continue;
    if (!map[node.parentId]) map[node.parentId] = [];
    map[node.parentId].push(node);
  }
  for (const list of Object.values(map)) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }
  return map;
}
