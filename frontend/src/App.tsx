import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { HeaderBar } from './components/HeaderBar';
import { MainDocument, type SelectionPopoverState } from './components/MainDocument';
import { MarginConnectorLayer, type ConnectorCurve } from './components/MarginConnectorLayer';
import { MarginRail, type DraftCommentState } from './components/MarginRail';
import { Sidebar } from './components/Sidebar';
import { TreeInspectorDrawer } from './components/TreeInspectorDrawer';
import { resolveAnchorToRange } from './core/anchor';
import {
  loadSettingsFromStorage,
  saveSettingsToStorage,
  type AppSettings,
} from './core/storage';
import {
  computeConversationCacheStats,
  createId,
  getMainPath,
  resolveNodeNavigation,
} from './core/tree';
import type {
  BranchId,
  ImageAttachment,
  NodeId,
  ReasoningEffort,
  SideBranchMeta,
  TextAnchor,
} from './core/types';
import { useConversations } from './hooks/useConversations';
import { useSglangConnection } from './hooks/useSglangConnection';

export function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettingsFromStorage());
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1120 : true,
  );
  const [marginRailOpen, setMarginRailOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  const [focusedBranchId, setFocusedBranchId] = useState<BranchId | null>(null);
  const [hoveredBranchId, setHoveredBranchId] = useState<BranchId | null>(null);
  const [selectionPopover, setSelectionPopover] = useState<SelectionPopoverState | null>(null);
  const [draftComments, setDraftComments] = useState<DraftCommentState[]>([]);
  const [lightboxImage, setLightboxImage] = useState<ImageAttachment | null>(null);
  const [mainReasoningEffort, setMainReasoningEffort] = useState<ReasoningEffort>('high');
  const [mainWebSearch, setMainWebSearch] = useState<boolean>(false);

  const workspaceScrollRef = useRef<HTMLElement | null>(null);
  const workspaceGridRef = useRef<HTMLDivElement | null>(null);
  const mainDocumentRef = useRef<HTMLElement | null>(null);
  const marginRailRef = useRef<HTMLDivElement | null>(null);
  const nodeElementsRef = useRef<Map<NodeId, HTMLElement>>(new Map());
  const jumpNonceRef = useRef(0);
  const [anchorTops, setAnchorTops] = useState<Record<string, number>>({});
  const [railCardTops, setRailCardTops] = useState<Record<string, number>>({});
  const [connectors, setConnectors] = useState<ConnectorCurve[]>([]);
  const [revealBranchRequest, setRevealBranchRequest] = useState<{
    nonce: number;
    branchId: BranchId;
  } | null>(null);
  const [jumpRequest, setJumpRequest] = useState<{
    nonce: number;
    kind: 'root' | 'main' | 'side';
    nodeId: NodeId;
    branchId?: BranchId;
  } | null>(null);
  const [highlightedNodeId, setHighlightedNodeId] = useState<NodeId | null>(null);

  // Apply light / dark / system theme to <html data-theme="...">
  useEffect(() => {
    const applyTheme = () => {
      const prefersDark =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      const resolved =
        settings.theme === 'system' ? (prefersDark ? 'dark' : 'light') : settings.theme;
      document.documentElement.setAttribute('data-theme', resolved);
    };
    applyTheme();

    if (
      settings.theme !== 'system' ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [settings.theme]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettingsToStorage(next);
      return next;
    });
  }, []);

  const cycleTheme = useCallback(() => {
    setSettings((prev) => {
      const order: AppSettings['theme'][] = ['system', 'light', 'dark'];
      const nextTheme = order[(order.indexOf(prev.theme) + 1) % order.length];
      const next = { ...prev, theme: nextTheme };
      saveSettingsToStorage(next);
      return next;
    });
  }, []);

  const connection = useSglangConnection({
    upstreamBaseUrl: settings.upstreamBaseUrl,
    modelOverride: settings.modelOverride,
    apiKey: settings.apiKey,
    mockMode: settings.mockMode,
  });

  const conv = useConversations({
    mockMode: settings.mockMode,
    upstreamBaseUrl: settings.upstreamBaseUrl,
    apiKey: settings.apiKey,
    activeModel: connection.activeModel,
  });

  const activeTree = conv.activeTree;

  const cacheStats = useMemo(() => computeConversationCacheStats(activeTree), [activeTree]);

  // Reset transient UI selection when switching conversations
  useEffect(() => {
    setSelectionPopover(null);
    setDraftComments([]);
    setFocusedBranchId(null);
    setHoveredBranchId(null);
    setMarginRailOpen(true);
    setJumpRequest(null);
    setRevealBranchRequest(null);
    setHighlightedNodeId(null);
  }, [activeTree.id]);

  // Dismiss floating Comment popover or image lightbox on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectionPopover(null);
        setLightboxImage(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const mainPathIds = useMemo(
    () => new Set(getMainPath(activeTree).map((n) => n.id)),
    [activeTree],
  );

  // Side branches anchored on the active main path (excluding promoted main continuations)
  const visibleBranches = useMemo(() => {
    return Object.values(activeTree.sideBranches).filter(
      (b) =>
        mainPathIds.has(b.anchorNodeId) &&
        !mainPathIds.has(b.openingNodeId) &&
        b.status !== 'promoted',
    );
  }, [activeTree.sideBranches, mainPathIds]);

  const visibleDrafts = useMemo(
    () => draftComments.filter((d) => mainPathIds.has(d.anchorNodeId)),
    [draftComments, mainPathIds],
  );

  const marginItemCount = visibleBranches.length + visibleDrafts.length;
  const showMarginRail = marginItemCount > 0 && marginRailOpen;

  const visibleBranchesByNode = useMemo(() => {
    const map: Record<NodeId, SideBranchMeta[]> = {};
    for (const branch of visibleBranches) {
      if (!map[branch.anchorNodeId]) map[branch.anchorNodeId] = [];
      map[branch.anchorNodeId].push(branch);
    }
    return map;
  }, [visibleBranches]);

  const measureAnchorTops = useCallback(() => {
    const originEl = marginRailRef.current ?? workspaceGridRef.current;
    if (!originEl) return;
    const originRect = originEl.getBoundingClientRect();
    const next: Record<string, number> = {};

    const measureRangeTop = (nodeEl: HTMLElement, anchor: TextAnchor): number | null => {
      const markdownEl =
        (nodeEl.querySelector('.markdown-body') as HTMLElement | null) ?? nodeEl;
      const range = resolveAnchorToRange(markdownEl, anchor);
      if (!range) return null;
      const rawRects =
        typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
      const validRects = rawRects.filter((r) => r.width > 0 && r.height > 0);
      const firstRect =
        validRects.length > 0
          ? validRects.reduce((min, r) => (r.top < min.top ? r : min), validRects[0])
          : typeof range.getBoundingClientRect === 'function'
            ? range.getBoundingClientRect()
            : null;
      if (!firstRect || (firstRect.height === 0 && firstRect.width === 0)) {
        return null;
      }
      return Math.max(0, Math.round(firstRect.top - originRect.top));
    };

    for (const [nodeId, el] of nodeElementsRef.current.entries()) {
      const rect = el.getBoundingClientRect();
      next[nodeId] = Math.max(0, Math.round(rect.top - originRect.top));
    }

    for (const branch of visibleBranches) {
      const nodeEl = nodeElementsRef.current.get(branch.anchorNodeId);
      const anchor = activeTree.nodes[branch.openingNodeId]?.anchor;
      if (nodeEl && anchor) {
        const rangeTop = measureRangeTop(nodeEl, anchor);
        if (rangeTop !== null) {
          next[branch.id] = rangeTop;
          continue;
        }
      }
      if (branch.anchorNodeId in next) {
        next[branch.id] = next[branch.anchorNodeId];
      }
    }

    for (const draft of visibleDrafts) {
      const nodeEl = nodeElementsRef.current.get(draft.anchorNodeId);
      const rangeTop = nodeEl ? measureRangeTop(nodeEl, draft.anchor) : null;
      if (rangeTop !== null) {
        next[draft.id] = rangeTop;
      } else if (draft.initialTop != null) {
        next[draft.id] = draft.initialTop;
      } else if (draft.anchorNodeId in next) {
        next[draft.id] = next[draft.anchorNodeId];
      }
    }

    setAnchorTops((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[k] === next[k])) {
        return prev;
      }
      return next;
    });
  }, [activeTree.nodes, visibleBranches, visibleDrafts]);

  const registerNodeElement = useCallback(
    (nodeId: NodeId, el: HTMLElement | null) => {
      if (el) {
        nodeElementsRef.current.set(nodeId, el);
      } else {
        nodeElementsRef.current.delete(nodeId);
      }
    },
    [],
  );

  useLayoutEffect(() => {
    measureAnchorTops();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(() => measureAnchorTops())
        : null;

    const onResize = () => measureAnchorTops();
    window.addEventListener('resize', onResize);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measureAnchorTops());
      if (workspaceGridRef.current) {
        ro.observe(workspaceGridRef.current);
      }
      if (mainDocumentRef.current) {
        ro.observe(mainDocumentRef.current);
      }
      for (const el of nodeElementsRef.current.values()) {
        ro.observe(el);
      }
    }
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [
    activeTree,
    visibleBranches,
    visibleDrafts,
    sidebarOpen,
    showMarginRail,
    inspectorOpen,
    measureAnchorTops,
  ]);

  const handleComputedTopsChange = useCallback((tops: Record<string, number>) => {
    setRailCardTops((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(tops);
      if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[k] === tops[k])) {
        return prev;
      }
      return tops;
    });
  }, []);

  // Measure SVG connector curves bridging the gutter between highlighted spans and margin cards
  useLayoutEffect(() => {
    if (!showMarginRail) {
      setConnectors((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const gridEl = workspaceGridRef.current;
    const docEl = mainDocumentRef.current;
    const railEl = marginRailRef.current;
    if (!gridEl || !docEl || !railEl) return;

    const gridRect = gridEl.getBoundingClientRect();
    const docRect = docEl.getBoundingClientRect();
    const railRect = railEl.getBoundingClientRect();

    // Skip connectors on stacked mobile layout where rail sits below document
    if (railRect.left <= docRect.right - 2) {
      setConnectors((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const x1 = Math.round(docRect.right - gridRect.left);
    const x2 = Math.round(railRect.left - gridRect.left);
    const railOffsetY = railRect.top - gridRect.top;
    const activeId = hoveredBranchId ?? focusedBranchId;

    const nextConnectors: ConnectorCurve[] = [];

    for (const branch of visibleBranches) {
      if (!(branch.id in railCardTops)) continue;
      const spanTop = anchorTops[branch.id] ?? anchorTops[branch.anchorNodeId];
      if (spanTop == null) continue;
      const isActive = branch.id === activeId;
      // Show subtle connector for open cards and always show for the focused/hovered card
      if (!isActive && branch.status !== 'open') continue;
      const tone: ConnectorCurve['tone'] =
        branch.status === 'resolved'
          ? 'resolved'
          : branch.status === 'merged'
            ? 'merged'
            : 'open';
      nextConnectors.push({
        id: branch.id,
        x1,
        y1: Math.round(railOffsetY + spanTop + 10),
        x2,
        y2: Math.round(railOffsetY + railCardTops[branch.id] + 22),
        tone,
        active: isActive,
      });
    }

    for (const draft of visibleDrafts) {
      if (!(draft.id in railCardTops)) continue;
      const spanTop = anchorTops[draft.id] ?? draft.initialTop ?? anchorTops[draft.anchorNodeId];
      if (spanTop == null) continue;
      const isActive = draft.id === activeId;
      nextConnectors.push({
        id: draft.id,
        x1,
        y1: Math.round(railOffsetY + spanTop + 10),
        x2,
        y2: Math.round(railOffsetY + railCardTops[draft.id] + 22),
        tone: 'draft',
        active: isActive,
      });
    }

    setConnectors((prev) => {
      if (
        prev.length === nextConnectors.length &&
        prev.every((p, idx) => {
          const n = nextConnectors[idx];
          return (
            p.id === n.id &&
            p.x1 === n.x1 &&
            p.y1 === n.y1 &&
            p.x2 === n.x2 &&
            p.y2 === n.y2 &&
            p.tone === n.tone &&
            p.active === n.active
          );
        })
      ) {
        return prev;
      }
      return nextConnectors;
    });
  }, [
    showMarginRail,
    visibleBranches,
    visibleDrafts,
    anchorTops,
    railCardTops,
    focusedBranchId,
    hoveredBranchId,
    sidebarOpen,
    inspectorOpen,
    settings.inspectorWidth,
  ]);

  const handleFocusBranch = useCallback((branchId: BranchId) => {
    setMarginRailOpen(true);
    setFocusedBranchId(branchId);
  }, []);

  const handleJumpToNode = useCallback(
    (nodeId: NodeId) => {
      if (!activeTree.nodes[nodeId]) return;
      const nav = resolveNodeNavigation(activeTree, nodeId);
      const { blockedByStream } = conv.ensureNodeOnMainPath(nodeId);
      if (blockedByStream) return;

      jumpNonceRef.current += 1;
      const nonce = jumpNonceRef.current;

      if (nav.kind === 'side') {
        setMarginRailOpen(true);
        setFocusedBranchId(nav.branchId);
        setRevealBranchRequest({ nonce, branchId: nav.branchId });
      }

      setJumpRequest({
        nonce,
        kind: nav.kind,
        nodeId,
        branchId: nav.kind === 'side' ? nav.branchId : undefined,
      });
    },
    [activeTree, conv],
  );

  // Execute smooth scroll + ~1.5s spotlight pulse after React commits any branch switch / card reveal
  useEffect(() => {
    if (!jumpRequest) return;

    let raf1: number | null = null;
    let raf2: number | null = null;
    let clearTimer: ReturnType<typeof setTimeout> | null = null;

    const performJump = () => {
      if (jumpRequest.kind === 'root') {
        const scroller = workspaceScrollRef.current;
        if (scroller && typeof scroller.scrollTo === 'function') {
          scroller.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (scroller) {
          scroller.scrollTop = 0;
        }
        const firstTurn = mainDocumentRef.current?.querySelector(
          '[data-node-id]',
        ) as HTMLElement | null;
        const firstId = firstTurn?.getAttribute('data-node-id') ?? null;
        setHighlightedNodeId(firstId);
      } else {
        const selectorId = jumpRequest.nodeId.replace(/"/g, '\\"');
        let targetEl = document.querySelector(`[data-node-id="${selectorId}"]`) as HTMLElement | null;
        if (!targetEl && jumpRequest.branchId) {
          const branchSel = jumpRequest.branchId.replace(/"/g, '\\"');
          targetEl = document.querySelector(`[data-branch-id="${branchSel}"]`) as HTMLElement | null;
        }
        if (targetEl && typeof targetEl.scrollIntoView === 'function') {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        setHighlightedNodeId(jumpRequest.nodeId);
      }

      clearTimer = setTimeout(() => {
        setHighlightedNodeId((prev) =>
          prev === jumpRequest.nodeId || jumpRequest.kind === 'root' ? null : prev,
        );
      }, 1600);
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(performJump);
      });
    } else {
      performJump();
    }

    return () => {
      if (raf1 !== null) window.cancelAnimationFrame(raf1);
      if (raf2 !== null) window.cancelAnimationFrame(raf2);
      if (clearTimer !== null) clearTimeout(clearTimer);
    };
  }, [jumpRequest]);

  const handleStartCommentFromSelection = useCallback(() => {
    if (!selectionPopover) return;
    setMarginRailOpen(true);
    const originEl = marginRailRef.current ?? workspaceGridRef.current;
    const initialTop = originEl
      ? Math.max(0, Math.round(selectionPopover.clientRect.top - originEl.getBoundingClientRect().top))
      : undefined;

    const existing = draftComments.find(
      (d) =>
        d.anchorNodeId === selectionPopover.anchorNodeId &&
        d.anchor.textStart === selectionPopover.anchor.textStart &&
        d.anchor.textEnd === selectionPopover.anchor.textEnd,
    );

    if (existing) {
      setFocusedBranchId(existing.id);
    } else {
      const newDraft: DraftCommentState = {
        id: createId('draft'),
        anchorNodeId: selectionPopover.anchorNodeId,
        anchor: selectionPopover.anchor,
        initialTop,
        createdAt: Date.now(),
      };
      setDraftComments((prev) => [...prev, newDraft]);
      setFocusedBranchId(newDraft.id);
    }

    setSelectionPopover(null);
    window.getSelection()?.removeAllRanges();
  }, [draftComments, selectionPopover]);

  const handleSubmitDraft = useCallback(
    async (
      draftId: string,
      anchorNodeId: NodeId,
      anchor: TextAnchor,
      question: string,
      effort: ReasoningEffort,
      images?: ImageAttachment[],
      webSearch?: boolean,
    ) => {
      setDraftComments((prev) => prev.filter((d) => d.id !== draftId));
      setHoveredBranchId((prev) => (prev === draftId ? null : prev));
      const newBranchId = await conv.openSideBranch(
        anchorNodeId,
        anchor,
        question,
        effort,
        images,
        webSearch,
      );
      if (newBranchId) {
        setFocusedBranchId(newBranchId);
      } else {
        setFocusedBranchId((prev) => (prev === draftId ? null : prev));
      }
    },
    [conv],
  );

  const handleCancelDraft = useCallback((draftId: string) => {
    setDraftComments((prev) => prev.filter((d) => d.id !== draftId));
    setFocusedBranchId((prev) => (prev === draftId ? null : prev));
    setHoveredBranchId((prev) => (prev === draftId ? null : prev));
  }, []);

  const handleLoadDemoThread = useCallback(() => {
    if (!settings.mockMode) {
      updateSettings({ mockMode: true });
    }
    conv.loadDemoThread();
  }, [conv, settings.mockMode, updateSettings]);

  return (
    <div className="app-shell">
      <HeaderBar
        title={activeTree.title}
        onRenameTitle={(nextTitle) => conv.renameChat(activeTree.id, nextTitle)}
        cacheStats={cacheStats}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((p) => !p)}
        marginItemCount={marginItemCount}
        marginRailOpen={marginRailOpen}
        onToggleMarginRail={() => setMarginRailOpen((p) => !p)}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen((p) => !p)}
        settings={settings}
        onUpdateSettings={updateSettings}
        onCycleTheme={cycleTheme}
        connection={connection}
        onLoadDemoThread={handleLoadDemoThread}
      />

      <div className="app-body">
        <Sidebar
          open={sidebarOpen}
          conversations={conv.conversations}
          activeId={activeTree.id}
          onSelect={conv.setActiveId}
          onNewChat={conv.createNewChat}
          onDelete={conv.deleteChat}
          onRename={conv.renameChat}
          onImportJson={conv.importChatFromJson}
        />

        <main
          ref={workspaceScrollRef}
          className="workspace-scroll"
          onScroll={() => {
            if (selectionPopover) setSelectionPopover(null);
          }}
        >
          <div
            className={`workspace-grid ${showMarginRail ? 'workspace-grid--with-margin' : 'workspace-grid--centered'}`}
            ref={workspaceGridRef}
          >
            {showMarginRail && <MarginConnectorLayer connectors={connectors} />}
            <MainDocument
              tree={activeTree}
              visibleBranchesByNode={visibleBranchesByNode}
              draftComments={visibleDrafts}
              focusedBranchId={focusedBranchId}
              hoveredBranchId={hoveredBranchId}
              highlightedNodeId={highlightedNodeId}
              isMainStreaming={conv.isBranchStreaming('main')}
              mockMode={settings.mockMode}
              mainReasoningEffort={mainReasoningEffort}
              onChangeMainReasoningEffort={setMainReasoningEffort}
              mainWebSearch={mainWebSearch}
              onChangeMainWebSearch={setMainWebSearch}
              selectionPopover={selectionPopover}
              onSelectAnchor={setSelectionPopover}
              onStartCommentFromSelection={handleStartCommentFromSelection}
              onDismissSelection={() => setSelectionPopover(null)}
              onFocusBranch={handleFocusBranch}
              onHoverBranch={setHoveredBranchId}
              onSendMain={conv.sendMainMessage}
              onStopMain={() => conv.stopStream('main')}
              onSwitchForkBranch={conv.switchForkBranch}
              onEditAndForkUser={conv.editAndForkUserMessage}
              onRegenerateAssistant={conv.regenerateAssistantMessage}
              onBranchFromAssistant={conv.branchFromAssistantMessage}
              onLoadDemoThread={handleLoadDemoThread}
              onUpdateSystemPrompt={conv.setSystemPrompt}
              registerNodeElement={registerNodeElement}
              documentRef={mainDocumentRef}
              onContentLayoutChange={measureAnchorTops}
              onPreviewImage={setLightboxImage}
            />

            {showMarginRail && (
              <MarginRail
                tree={activeTree}
                visibleBranches={visibleBranches}
                anchorTops={anchorTops}
                draftComments={visibleDrafts}
                focusedBranchId={focusedBranchId}
                hoveredBranchId={hoveredBranchId}
                mainReasoningEffort={mainReasoningEffort}
                mainWebSearch={mainWebSearch}
                railRef={marginRailRef}
                isBranchStreaming={conv.isBranchStreaming}
                onSubmitDraft={handleSubmitDraft}
                onCancelDraft={handleCancelDraft}
                onFocusBranch={handleFocusBranch}
                onHoverBranch={setHoveredBranchId}
                onSendFollowUp={conv.sendSideFollowUp}
                onStopStream={conv.stopStream}
                onToggleResolve={conv.toggleResolveBranch}
                onPrepareMerge={conv.prepareMergePreview}
                onCommitMerge={conv.commitMerge}
                onPromote={conv.promoteBranch}
                onPreviewImage={setLightboxImage}
                onComputedTopsChange={handleComputedTopsChange}
                revealBranchRequest={revealBranchRequest}
                highlightedNodeId={highlightedNodeId}
              />
            )}
          </div>
        </main>

        <TreeInspectorDrawer
          open={inspectorOpen}
          tree={activeTree}
          width={settings.inspectorWidth}
          onChangeWidth={(nextWidth) => updateSettings({ inspectorWidth: nextWidth })}
          onClose={() => setInspectorOpen(false)}
          onSwitchForkBranch={conv.switchForkBranch}
          onFocusBranch={handleFocusBranch}
          onSelectNode={handleJumpToNode}
        />
      </div>

      {lightboxImage && (
        <div
          className="image-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.name}
          onClick={() => setLightboxImage(null)}
        >
          <div className="image-lightbox-content" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="image-lightbox-close"
              onClick={() => setLightboxImage(null)}
              aria-label="Close image preview"
            >
              <X size={18} />
            </button>
            <img src={lightboxImage.dataUrl} alt={lightboxImage.name} />
            <div className="image-lightbox-caption">{lightboxImage.name}</div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
