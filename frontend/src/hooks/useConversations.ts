import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createDemoConversationTree, streamMockCompletion } from '../core/mockEngine';
import { streamChatCompletion } from '../core/sse';
import {
  IS_DEMO_BUILD,
  loadConversationsFromStorage,
  parseImportedConversation,
  saveConversationsToStorage,
} from '../core/storage';
import {
  CONDENSE_PROMPT,
  MERGE_CONDENSE_THRESHOLD,
  appendMainUserTurn,
  appendSideUserTurn,
  buildPrompt,
  commitMergeToMain,
  computeSideBranchDeltaTokens,
  createConversationTree,
  createSideBranch,
  finalizeAssistantNode,
  forkFromAssistantTurn,
  forkUserTurn,
  getLastAssistantInSideBranch,
  getMainPath,
  promoteToMain,
  regenerateAssistantTurn,
  renameConversation,
  resolveNodeNavigation,
  setSideBranchStatus,
  startAssistantTurn,
  switchMainBranch,
  switchMainPathToIncludeNode,
  updateRootSystemPrompt,
  updateStreamingAssistantNode,
} from '../core/tree';
import type {
  BranchId,
  ChatMessage,
  ConversationTree,
  ImageAttachment,
  NodeId,
  ReasoningEffort,
  TextAnchor,
  TurnTelemetry,
  WebActivityEvent,
} from '../core/types';

export interface MergePreviewResult {
  branchId: BranchId;
  deltaTokens: number;
  condensed: boolean;
  takeaway: string;
  condenseTelemetry?: TurnTelemetry;
}

export interface UseConversationsOptions {
  mockMode: boolean;
  upstreamBaseUrl: string;
  apiKey?: string;
  activeModel: string;
}

export function useConversations(options: UseConversationsOptions) {
  const { mockMode, upstreamBaseUrl, apiKey, activeModel } = options;

  const [conversations, setConversations] = useState<ConversationTree[]>(() => {
    const saved = loadConversationsFromStorage();
    if (saved.length > 0) return saved;
    return [IS_DEMO_BUILD ? createDemoConversationTree() : createConversationTree()];
  });

  const [activeId, setActiveId] = useState<string>(() => conversations[0]?.id ?? '');
  const [streamingKeys, setStreamingKeys] = useState<Record<string, NodeId>>({});

  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;

  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const controllersRef = useRef<Map<string, AbortController>>(new Map());

  useEffect(() => {
    saveConversationsToStorage(conversations);
  }, [conversations]);

  const activeTree = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? conversations[0],
    [conversations, activeId],
  );

  const updateTreeById = useCallback(
    (treeId: string, updater: (tree: ConversationTree) => ConversationTree) => {
      setConversations((prev) => prev.map((c) => (c.id === treeId ? updater(c) : c)));
    },
    [],
  );

  const getTreeById = useCallback((treeId: string): ConversationTree | undefined => {
    return conversationsRef.current.find((c) => c.id === treeId);
  }, []);

  const streamKeyFor = (treeId: string, branchKey: 'main' | BranchId) => `${treeId}::${branchKey}`;

  const isBranchStreaming = useCallback(
    (branchKey: 'main' | BranchId): boolean => {
      if (!activeTree) return false;
      return Boolean(streamingKeys[streamKeyFor(activeTree.id, branchKey)]);
    },
    [activeTree, streamingKeys],
  );

  const stopStream = useCallback(
    (branchKey: 'main' | BranchId) => {
      const treeId = activeIdRef.current;
      const key = streamKeyFor(treeId, branchKey);
      const controller = controllersRef.current.get(key);
      if (controller) {
        controller.abort();
      }
    },
    [],
  );

  const runCompletionStream = useCallback(
    async (params: {
      treeId: string;
      branchKey: 'main' | BranchId;
      assistantNodeId: NodeId;
      messages: ChatMessage[];
      reasoningEffort: ReasoningEffort;
      webSearch?: boolean;
    }) => {
      const key = streamKeyFor(params.treeId, params.branchKey);
      // Enforce max 1 active stream per branch
      if (controllersRef.current.has(key)) {
        return;
      }

      const controller = new AbortController();
      controllersRef.current.set(key, controller);
      setStreamingKeys((prev) => ({ ...prev, [key]: params.assistantNodeId }));

      const onDelta = (delta: {
        contentDelta?: string;
        reasoningDelta?: string;
        webEvent?: WebActivityEvent;
      }) => {
        updateTreeById(params.treeId, (tree) => {
          const target = tree.nodes[params.assistantNodeId];
          if (!target || target.status !== 'streaming') return tree;
          return updateStreamingAssistantNode(tree, params.assistantNodeId, delta);
        });
      };

      try {
        const result = mockMode
          ? await streamMockCompletion({
              messages: params.messages,
              reasoningEffort: params.reasoningEffort,
              webSearch: params.webSearch,
              signal: controller.signal,
              onDelta,
            })
          : await streamChatCompletion({
              messages: params.messages,
              model: activeModel,
              reasoningEffort: params.reasoningEffort,
              webSearch: params.webSearch,
              upstreamBaseUrl,
              apiKey,
              signal: controller.signal,
              onDelta,
            });

        updateTreeById(params.treeId, (tree) => {
          const target = tree.nodes[params.assistantNodeId];
          if (!target || target.status !== 'streaming') return tree;
          return finalizeAssistantNode(tree, params.assistantNodeId, {
            status: result.aborted ? 'stopped' : 'final',
            telemetry: result.telemetry,
          });
        });
      } catch (err) {
        const errMsg = (err as Error).message || 'Request failed';
        updateTreeById(params.treeId, (tree) => {
          const target = tree.nodes[params.assistantNodeId];
          if (!target || target.status !== 'streaming') return tree;
          return finalizeAssistantNode(tree, params.assistantNodeId, {
            status: 'error',
            errorFallbackContent: `**Request error:** ${errMsg}`,
          });
        });
      } finally {
        controllersRef.current.delete(key);
        setStreamingKeys((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [activeModel, apiKey, mockMode, updateTreeById, upstreamBaseUrl],
  );

  const sendMainMessage = useCallback(
    async (
      text: string,
      reasoningEffort: ReasoningEffort,
      images?: ImageAttachment[],
      webSearch?: boolean,
    ) => {
      const trimmed = text.trim();
      const hasImages = Boolean(images && images.length > 0);
      if (!trimmed && !hasImages) return;
      const tree = getTreeById(activeIdRef.current);
      if (!tree) return;

      const key = streamKeyFor(tree.id, 'main');
      if (controllersRef.current.has(key)) return;

      const { tree: afterUser, node: userNode } = appendMainUserTurn(tree, trimmed, Date.now(), images);
      const messages = buildPrompt(afterUser, userNode.id);
      const { tree: afterStart, node: asstNode } = startAssistantTurn(afterUser, {
        parentId: userNode.id,
      });

      updateTreeById(tree.id, () => afterStart);

      await runCompletionStream({
        treeId: tree.id,
        branchKey: 'main',
        assistantNodeId: asstNode.id,
        messages,
        reasoningEffort,
        webSearch,
      });
    },
    [getTreeById, runCompletionStream, updateTreeById],
  );

  const openSideBranch = useCallback(
    async (
      anchorNodeId: NodeId,
      anchor: TextAnchor,
      question: string,
      reasoningEffort: ReasoningEffort,
      images?: ImageAttachment[],
      webSearch?: boolean,
    ): Promise<BranchId | null> => {
      const trimmed = question.trim();
      const hasImages = Boolean(images && images.length > 0);
      if (!trimmed && !hasImages) return null;
      const tree = getTreeById(activeIdRef.current);
      if (!tree) return null;

      const { tree: afterBranch, branch, openingNode } = createSideBranch(
        tree,
        anchorNodeId,
        anchor,
        trimmed,
        Date.now(),
        images,
      );
      const messages = buildPrompt(afterBranch, openingNode.id);
      const { tree: afterStart, node: asstNode } = startAssistantTurn(afterBranch, {
        parentId: openingNode.id,
        branchId: branch.id,
      });

      updateTreeById(tree.id, () => afterStart);

      void runCompletionStream({
        treeId: tree.id,
        branchKey: branch.id,
        assistantNodeId: asstNode.id,
        messages,
        reasoningEffort,
        webSearch,
      });

      return branch.id;
    },
    [getTreeById, runCompletionStream, updateTreeById],
  );

  const sendSideFollowUp = useCallback(
    async (
      branchId: BranchId,
      text: string,
      reasoningEffort: ReasoningEffort,
      images?: ImageAttachment[],
      webSearch?: boolean,
    ) => {
      const trimmed = text.trim();
      const hasImages = Boolean(images && images.length > 0);
      if (!trimmed && !hasImages) return;
      const tree = getTreeById(activeIdRef.current);
      if (!tree) return;

      const key = streamKeyFor(tree.id, branchId);
      if (controllersRef.current.has(key)) return;

      const { tree: afterUser, node: userNode } = appendSideUserTurn(
        tree,
        branchId,
        trimmed,
        Date.now(),
        images,
      );
      const messages = buildPrompt(afterUser, userNode.id);
      const { tree: afterStart, node: asstNode } = startAssistantTurn(afterUser, {
        parentId: userNode.id,
        branchId,
      });

      updateTreeById(tree.id, () => afterStart);

      await runCompletionStream({
        treeId: tree.id,
        branchKey: branchId,
        assistantNodeId: asstNode.id,
        messages,
        reasoningEffort,
        webSearch,
      });
    },
    [getTreeById, runCompletionStream, updateTreeById],
  );

  const toggleResolveBranch = useCallback(
    (branchId: BranchId) => {
      const treeId = activeIdRef.current;
      updateTreeById(treeId, (tree) => {
        const branch = tree.sideBranches[branchId];
        if (!branch) return tree;
        const nextStatus = branch.status === 'resolved' ? 'open' : 'resolved';
        return setSideBranchStatus(tree, branchId, nextStatus);
      });
    },
    [updateTreeById],
  );

  const prepareMergePreview = useCallback(
    async (branchId: BranchId): Promise<MergePreviewResult> => {
      const tree = getTreeById(activeIdRef.current);
      if (!tree) {
        throw new Error('No active conversation');
      }
      const branch = tree.sideBranches[branchId];
      if (!branch) {
        throw new Error(`Side branch ${branchId} not found`);
      }

      const deltaTokens = computeSideBranchDeltaTokens(tree, branchId);
      if (deltaTokens < MERGE_CONDENSE_THRESHOLD) {
        const lastAssistant = getLastAssistantInSideBranch(tree, branchId);
        return {
          branchId,
          deltaTokens,
          condensed: false,
          takeaway: lastAssistant?.content.trim() || '',
        };
      }

      // Ephemeral condense call on top of side branch's hot prefix (NOT stored in side branch).
      // Match the side branch's latest assistant reasoning_effort so token-0 prefix stays cached.
      const lastSideAssistant = getLastAssistantInSideBranch(tree, branchId);
      const condenseEffort: ReasoningEffort = lastSideAssistant?.telemetry?.reasoningEffort ?? 'high';
      const condenseMessages: ChatMessage[] = [
        ...buildPrompt(tree, branch.leafId),
        { role: 'user', content: CONDENSE_PROMPT },
      ];

      const result = mockMode
        ? await streamMockCompletion({
            messages: condenseMessages,
            reasoningEffort: condenseEffort,
            isCondense: true,
          })
        : await streamChatCompletion({
            messages: condenseMessages,
            model: activeModel,
            reasoningEffort: condenseEffort,
            upstreamBaseUrl,
            apiKey,
          });

      return {
        branchId,
        deltaTokens,
        condensed: true,
        takeaway: result.content.trim(),
        condenseTelemetry: result.telemetry,
      };
    },
    [activeModel, apiKey, getTreeById, mockMode, upstreamBaseUrl],
  );

  const commitMerge = useCallback(
    (params: {
      branchId: BranchId;
      takeaway: string;
      condensed: boolean;
      deltaTokens: number;
      condenseTelemetry?: TurnTelemetry;
    }) => {
      const treeId = activeIdRef.current;
      updateTreeById(treeId, (tree) => commitMergeToMain(tree, params).tree);
    },
    [updateTreeById],
  );

  const promoteBranch = useCallback(
    (branchId: BranchId) => {
      const treeId = activeIdRef.current;
      updateTreeById(treeId, (tree) => promoteToMain(tree, branchId));
    },
    [updateTreeById],
  );

  const switchForkBranch = useCallback(
    (forkNodeId: NodeId, targetChildId: NodeId) => {
      const treeId = activeIdRef.current;
      const key = streamKeyFor(treeId, 'main');
      if (controllersRef.current.has(key)) return;
      updateTreeById(treeId, (tree) => switchMainBranch(tree, forkNodeId, targetChildId));
    },
    [updateTreeById],
  );

  const ensureNodeOnMainPath = useCallback(
    (targetNodeId: NodeId): { switched: boolean; blockedByStream: boolean } => {
      const treeId = activeIdRef.current;
      const tree = getTreeById(treeId);
      if (!tree || !tree.nodes[targetNodeId]) {
        return { switched: false, blockedByStream: false };
      }

      const nav = resolveNodeNavigation(tree, targetNodeId);
      const alreadyOnMain = getMainPath(tree).some((n) => n.id === nav.requiredMainNodeId);
      if (alreadyOnMain) {
        return { switched: false, blockedByStream: false };
      }

      const key = streamKeyFor(treeId, 'main');
      if (controllersRef.current.has(key)) {
        return { switched: false, blockedByStream: true };
      }

      updateTreeById(treeId, (curr) =>
        switchMainPathToIncludeNode(curr, nav.requiredMainNodeId),
      );
      return { switched: true, blockedByStream: false };
    },
    [getTreeById, updateTreeById],
  );

  const editAndForkUserMessage = useCallback(
    async (
      targetUserNodeId: NodeId,
      text: string,
      reasoningEffort: ReasoningEffort,
      images?: ImageAttachment[],
      webSearch?: boolean,
    ) => {
      const trimmed = text.trim();
      const hasImages = Boolean(images && images.length > 0);
      if (!trimmed && !hasImages) return;
      const tree = getTreeById(activeIdRef.current);
      if (!tree) return;

      const key = streamKeyFor(tree.id, 'main');
      if (controllersRef.current.has(key)) return;

      const { tree: afterFork, node: newUserNode } = forkUserTurn(
        tree,
        targetUserNodeId,
        trimmed,
        Date.now(),
        images,
      );
      const messages = buildPrompt(afterFork, newUserNode.id);
      const { tree: afterStart, node: asstNode } = startAssistantTurn(afterFork, {
        parentId: newUserNode.id,
      });

      updateTreeById(tree.id, () => afterStart);

      await runCompletionStream({
        treeId: tree.id,
        branchKey: 'main',
        assistantNodeId: asstNode.id,
        messages,
        reasoningEffort,
        webSearch,
      });
    },
    [getTreeById, runCompletionStream, updateTreeById],
  );

  const regenerateAssistantMessage = useCallback(
    async (
      targetAssistantNodeId: NodeId,
      reasoningEffort: ReasoningEffort,
      webSearch?: boolean,
    ) => {
      const tree = getTreeById(activeIdRef.current);
      if (!tree) return;

      const key = streamKeyFor(tree.id, 'main');
      if (controllersRef.current.has(key)) return;

      const {
        tree: afterStart,
        node: asstNode,
        promptParentId,
      } = regenerateAssistantTurn(tree, targetAssistantNodeId, Date.now());
      const messages = buildPrompt(afterStart, promptParentId);

      updateTreeById(tree.id, () => afterStart);

      await runCompletionStream({
        treeId: tree.id,
        branchKey: 'main',
        assistantNodeId: asstNode.id,
        messages,
        reasoningEffort,
        webSearch,
      });
    },
    [getTreeById, runCompletionStream, updateTreeById],
  );

  const branchFromAssistantMessage = useCallback(
    async (
      anchorAssistantNodeId: NodeId,
      text: string,
      reasoningEffort: ReasoningEffort,
      images?: ImageAttachment[],
      webSearch?: boolean,
    ) => {
      const trimmed = text.trim();
      const hasImages = Boolean(images && images.length > 0);
      if (!trimmed && !hasImages) return;
      const tree = getTreeById(activeIdRef.current);
      if (!tree) return;

      const key = streamKeyFor(tree.id, 'main');
      if (controllersRef.current.has(key)) return;

      const { tree: afterFork, node: userNode } = forkFromAssistantTurn(
        tree,
        anchorAssistantNodeId,
        trimmed,
        Date.now(),
        images,
      );
      const messages = buildPrompt(afterFork, userNode.id);
      const { tree: afterStart, node: asstNode } = startAssistantTurn(afterFork, {
        parentId: userNode.id,
      });

      updateTreeById(tree.id, () => afterStart);

      await runCompletionStream({
        treeId: tree.id,
        branchKey: 'main',
        assistantNodeId: asstNode.id,
        messages,
        reasoningEffort,
        webSearch,
      });
    },
    [getTreeById, runCompletionStream, updateTreeById],
  );

  const renameChat = useCallback(
    (id: string, title: string) => {
      updateTreeById(id, (tree) => renameConversation(tree, title));
    },
    [updateTreeById],
  );

  const setSystemPrompt = useCallback(
    (systemPrompt: string) => {
      const treeId = activeIdRef.current;
      updateTreeById(treeId, (tree) => {
        if (Object.keys(tree.nodes).length > 1) return tree;
        return updateRootSystemPrompt(tree, systemPrompt);
      });
    },
    [updateTreeById],
  );

  const createNewChat = useCallback(() => {
    const fresh = createConversationTree();
    setConversations((prev) => [fresh, ...prev]);
    setActiveId(fresh.id);
    return fresh;
  }, []);

  const loadDemoThread = useCallback(() => {
    const demo = createDemoConversationTree();
    setConversations((prev) => [demo, ...prev]);
    setActiveId(demo.id);
    return demo;
  }, []);

  const deleteChat = useCallback((id: string) => {
    setConversations((prev) => {
      const remaining = prev.filter((c) => c.id !== id);
      if (remaining.length === 0) {
        const fresh = createConversationTree();
        setActiveId(fresh.id);
        return [fresh];
      }
      if (activeIdRef.current === id) {
        setActiveId(remaining[0].id);
      }
      return remaining;
    });
  }, []);

  const importChatFromJson = useCallback((jsonText: string): ConversationTree => {
    const imported = parseImportedConversation(jsonText);
    setConversations((prev) => {
      const exists = prev.some((c) => c.id === imported.id);
      const nextTree = exists ? { ...imported, id: `${imported.id}_${Date.now().toString(36)}` } : imported;
      setActiveId(nextTree.id);
      return [nextTree, ...prev];
    });
    return imported;
  }, []);

  return {
    conversations,
    activeTree,
    activeId,
    setActiveId,
    isBranchStreaming,
    stopStream,
    sendMainMessage,
    openSideBranch,
    sendSideFollowUp,
    toggleResolveBranch,
    prepareMergePreview,
    commitMerge,
    promoteBranch,
    switchForkBranch,
    ensureNodeOnMainPath,
    editAndForkUserMessage,
    regenerateAssistantMessage,
    branchFromAssistantMessage,
    renameChat,
    setSystemPrompt,
    createNewChat,
    loadDemoThread,
    deleteChat,
    importChatFromJson,
  };
}
