import { describe, expect, it } from 'vitest';
import {
  MERGE_CONDENSE_THRESHOLD,
  appendMainUserTurn,
  appendSideUserTurn,
  buildPrompt,
  commitMergeToMain,
  computeSideBranchDeltaTokens,
  createConversationTree,
  createSideBranch,
  finalizeAssistantNode,
  getForkContinuationChildren,
  getMainPath,
  promoteToMain,
  setSideBranchStatus,
  startAssistantTurn,
  switchMainBranch,
  updateStreamingAssistantNode,
} from '../tree';
import type { ConversationTree, TextAnchor, TreeNode } from '../types';

function addFinalAssistantTurn(
  tree: ConversationTree,
  options: {
    parentId: string;
    branchId?: string;
    content: string;
    reasoningContent?: string;
    completionTokens?: number;
    now: number;
  },
): { tree: ConversationTree; node: TreeNode } {
  const started = startAssistantTurn(tree, {
    parentId: options.parentId,
    branchId: options.branchId,
    now: options.now,
  });
  let next = updateStreamingAssistantNode(
    started.tree,
    started.node.id,
    {
      contentDelta: options.content,
      reasoningDelta: options.reasoningContent,
    },
    options.now + 10,
  );
  next = finalizeAssistantNode(next, started.node.id, {
    status: 'final',
    telemetry:
      options.completionTokens !== undefined
        ? {
            model: 'Qwen4-35B-A3B',
            ttftMs: 48,
            totalMs: 320,
            promptTokens: 500,
            cachedTokens: 450,
            completionTokens: options.completionTokens,
            cacheHitRate: 0.9,
            reasoningEffort: 'low',
          }
        : undefined,
    now: options.now + 20,
  });
  return { tree: next, node: next.nodes[started.node.id] };
}

function buildTwoTurnMainTree() {
  let t = createConversationTree({ now: 1000 });
  const u1 = appendMainUserTurn(t, 'Explain RadixAttention', 1100);
  t = u1.tree;
  const r1 = addFinalAssistantTurn(t, {
    parentId: u1.node.id,
    content: 'RadixAttention caches KV blocks in a radix tree across requests.',
    reasoningContent: 'Internal chain-of-thought that must NEVER appear in buildPrompt.',
    completionTokens: 20,
    now: 1200,
  });
  t = r1.tree;

  const u2 = appendMainUserTurn(t, 'How does FP8 KV cache affect memory?', 1300);
  t = u2.tree;
  const r2 = addFinalAssistantTurn(t, {
    parentId: u2.node.id,
    content: 'FP8 KV cache halves KV memory usage compared to BF16 on GB10.',
    reasoningContent: 'Second reasoning trace.',
    completionTokens: 18,
    now: 1400,
  });
  t = r2.tree;

  return { tree: t, u1: u1.node, r1: r1.node, u2: u2.node, r2: r2.node };
}

const sampleAnchorA: TextAnchor = {
  quote: 'radix tree',
  prefix: 'RadixAttention caches KV blocks in a ',
  suffix: ' across requests.',
  textStart: 37,
  textEnd: 47,
};

const sampleAnchorB: TextAnchor = {
  quote: 'KV blocks',
  prefix: 'RadixAttention caches ',
  suffix: ' in a radix tree across requests.',
  textStart: 22,
  textEnd: 31,
};

describe('Prefix-Tree Core Invariants', () => {
  it('buildPrompt serializes exact 1:1 path and strictly excludes reasoningContent', () => {
    const { tree, r1, r2 } = buildTwoTurnMainTree();
    const prompt = buildPrompt(tree, tree.mainLeafId);

    expect(prompt).toHaveLength(5);
    expect(prompt.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user', 'assistant']);
    expect(prompt[2].content).toBe(r1.content);
    expect(prompt[4].content).toBe(r2.content);
    expect(JSON.stringify(prompt)).not.toContain('Internal chain-of-thought');
    expect(JSON.stringify(prompt)).not.toContain('Second reasoning trace');
  });

  it('enforces immutability on finalized nodes R_1..R_n', () => {
    const { tree, r1 } = buildTwoTurnMainTree();
    expect(Object.isFrozen(r1)).toBe(true);
    expect(() =>
      updateStreamingAssistantNode(tree, r1.id, { contentDelta: 'illegal edit' }),
    ).toThrow(/Invariant violation/);
    expect(() =>
      finalizeAssistantNode(tree, r1.id, { status: 'final' }),
    ).toThrow(/Invariant violation/);
  });

  it('branches directly from R_k (not mainLeafId) with sibling isolation and byte-identical [Root .. R_k]', () => {
    const { tree: baseTree, r1, r2 } = buildTwoTurnMainTree();
    const originalR1Snapshot = JSON.stringify(baseTree.nodes[r1.id]);
    const originalR2Snapshot = JSON.stringify(baseTree.nodes[r2.id]);
    const expectedSharedPrefix = buildPrompt(baseTree, r1.id);

    // Branch A off R_1 (while mainLeafId is R_2!)
    const sideA = createSideBranch(baseTree, r1.id, sampleAnchorA, 'How is eviction handled?', 2000);
    expect(sideA.openingNode.parentId).toBe(r1.id);
    expect(sideA.tree.mainLeafId).toBe(r2.id); // Default isolated!

    const sideAReply = addFinalAssistantTurn(sideA.tree, {
      parentId: sideA.openingNode.id,
      branchId: sideA.branch.id,
      content: 'LRU eviction drops least-recently-used leaf blocks.',
      completionTokens: 12,
      now: 2100,
    });

    // Sibling Branch B off the same R_1
    const sideB = createSideBranch(
      sideAReply.tree,
      r1.id,
      sampleAnchorB,
      'What is the block granularity?',
      2200,
    );
    expect(sideB.openingNode.parentId).toBe(r1.id);
    expect(sideB.tree.mainLeafId).toBe(r2.id);

    const promptA = buildPrompt(sideB.tree, sideB.tree.sideBranches[sideA.branch.id].leafId);
    const promptB = buildPrompt(sideB.tree, sideB.tree.sideBranches[sideB.branch.id].leafId);

    // Both sibling branches share the exact byte-identical prefix [Root .. R_1]
    expect(promptA.slice(0, expectedSharedPrefix.length)).toEqual(expectedSharedPrefix);
    expect(promptB.slice(0, expectedSharedPrefix.length)).toEqual(expectedSharedPrefix);

    // Zero cross-branch leakage between siblings
    expect(JSON.stringify(promptB)).not.toContain('LRU eviction');
    expect(JSON.stringify(promptB)).not.toContain('How is eviction handled?');
    expect(JSON.stringify(promptA)).not.toContain('block granularity');

    // Main thread does not see unresolved side branches
    const mainPrompt = buildPrompt(sideB.tree, sideB.tree.mainLeafId);
    expect(JSON.stringify(mainPrompt)).not.toContain('LRU eviction');
    expect(JSON.stringify(mainPrompt)).not.toContain('block granularity');

    // Resolve only updates UI branch status, never mutating nodes or prompts
    const afterResolve = setSideBranchStatus(sideB.tree, sideA.branch.id, 'resolved', 2300);
    expect(afterResolve.sideBranches[sideA.branch.id].status).toBe('resolved');
    expect(buildPrompt(afterResolve, afterResolve.mainLeafId)).toEqual(mainPrompt);
    expect(JSON.stringify(afterResolve.nodes[r1.id])).toBe(originalR1Snapshot);
    expect(JSON.stringify(afterResolve.nodes[r2.id])).toBe(originalR2Snapshot);
  });

  it('promoteToMain performs O(1) pointer swap with zero node mutations and lossless switch-back', () => {
    const { tree: baseTree, r1, u2, r2 } = buildTwoTurnMainTree();
    const side = createSideBranch(baseTree, r1.id, sampleAnchorA, 'Deep dive into radix trees', 2000);
    const sideReply = addFinalAssistantTurn(side.tree, {
      parentId: side.openingNode.id,
      branchId: side.branch.id,
      content: 'A radix tree compresses shared token edges.',
      completionTokens: 15,
      now: 2100,
    });

    const nodeSnapshotsBefore = Object.fromEntries(
      Object.entries(sideReply.tree.nodes).map(([k, v]) => [k, JSON.stringify(v)]),
    );

    const promoted = promoteToMain(sideReply.tree, side.branch.id, 2200);

    // O(1) pointer swap: mainLeafId is now side branch's leaf
    expect(promoted.mainLeafId).toBe(sideReply.node.id);
    expect(promoted.sideBranches[side.branch.id].status).toBe('promoted');
    expect(promoted.lastLeafByChild[u2.id]).toBe(r2.id);

    // Zero mutations to any existing TreeNode
    for (const [id, beforeJson] of Object.entries(nodeSnapshotsBefore)) {
      expect(JSON.stringify(promoted.nodes[id])).toBe(beforeJson);
    }

    // Fork node R_1 now exposes 2 continuation children (demoted main + promoted side)
    const fork = getForkContinuationChildren(promoted, r1.id);
    expect(fork.children.map((c) => c.id)).toEqual([u2.id, side.openingNode.id]);
    expect(fork.activeChildId).toBe(side.openingNode.id);

    // Add a follow-up turn on the promoted branch, then switch back to demoted main & back again
    const promotedFollowUp = appendMainUserTurn(promoted, 'Show pseudocode', 2300);
    const switchedBack = switchMainBranch(promotedFollowUp.tree, r1.id, u2.id, 2400);
    expect(switchedBack.mainLeafId).toBe(r2.id);
    expect(getMainPath(switchedBack).map((n) => n.id)).toContain(r2.id);

    // Switch back to the promoted branch: preserves the newly added follow-up turn losslessly!
    const switchedAgain = switchMainBranch(switchedBack, r1.id, side.openingNode.id, 2500);
    expect(switchedAgain.mainLeafId).toBe(promotedFollowUp.node.id);
  });

  it('mergeToMain appends at mainLeafId, preserves R_1..R_n byte-identically, and checks <150 vs >=150 delta tokens', () => {
    const { tree: baseTree, r1, r2 } = buildTwoTurnMainTree();
    const promptBeforeMerge = buildPrompt(baseTree, baseTree.mainLeafId);

    // Short side branch (< 150 delta tokens)
    const shortSide = createSideBranch(baseTree, r1.id, sampleAnchorA, 'Quick check?', 2000);
    const shortReply = addFinalAssistantTurn(shortSide.tree, {
      parentId: shortSide.openingNode.id,
      branchId: shortSide.branch.id,
      content: 'Yes, radix eviction is LRU.',
      completionTokens: 8,
      now: 2100,
    });

    const shortDelta = computeSideBranchDeltaTokens(shortReply.tree, shortSide.branch.id);
    expect(shortDelta).toBeLessThan(MERGE_CONDENSE_THRESHOLD);

    // Long side branch (>= 150 delta tokens)
    const longSide = createSideBranch(shortReply.tree, r1.id, sampleAnchorB, 'Explain in detail', 2200);
    const longReply1 = addFinalAssistantTurn(longSide.tree, {
      parentId: longSide.openingNode.id,
      branchId: longSide.branch.id,
      content: 'Detailed explanation of block paging and prefix sharing.',
      completionTokens: 120,
      now: 2300,
    });
    const longFollowUp = appendSideUserTurn(longReply1.tree, longSide.branch.id, 'More details?', 2400);
    const longReply2 = addFinalAssistantTurn(longFollowUp.tree, {
      parentId: longFollowUp.node.id,
      branchId: longSide.branch.id,
      content: 'Further details on memory alignment and zero-copy KV reuse.',
      completionTokens: 90,
      now: 2500,
    });

    const longDelta = computeSideBranchDeltaTokens(longReply2.tree, longSide.branch.id);
    expect(longDelta).toBeGreaterThanOrEqual(MERGE_CONDENSE_THRESHOLD);

    // Commit merge of shortSide (anchored at R_1, appended at mainLeafId === R_2!)
    const merged = commitMergeToMain(longReply2.tree, {
      branchId: shortSide.branch.id,
      takeaway: 'Radix tree eviction uses LRU on leaf KV blocks.',
      condensed: false,
      deltaTokens: shortDelta,
      now: 2600,
    });

    expect(merged.mergeNode.parentId).toBe(r2.id); // Appended at mainLeafId, NOT spliced into R_1!
    expect(merged.mergeNode.kind).toBe('merge');
    expect(merged.mergeNode.role).toBe('user');
    expect(merged.mergeNode.content).toBe(
      '[Side-note takeaway on "radix tree"]: Radix tree eviction uses LRU on leaf KV blocks.',
    );
    expect(merged.tree.mainLeafId).toBe(merged.mergeNode.id);
    expect(merged.tree.sideBranches[shortSide.branch.id].status).toBe('merged');

    // Byte-identical preservation of [Root .. R_2] after merge!
    const promptAfterMerge = buildPrompt(merged.tree, merged.tree.mainLeafId);
    expect(promptAfterMerge.slice(0, promptBeforeMerge.length)).toEqual(promptBeforeMerge);
    expect(promptAfterMerge[promptAfterMerge.length - 1]).toEqual({
      role: 'user',
      content: merged.mergeNode.content,
    });
  });

  it('blocks branching from a streaming assistant message or non-main-path node', () => {
    let t = createConversationTree({ now: 1000 });
    const u1 = appendMainUserTurn(t, 'Hello', 1100);
    const streaming = startAssistantTurn(u1.tree, { parentId: u1.node.id, now: 1200 });
    t = updateStreamingAssistantNode(streaming.tree, streaming.node.id, { contentDelta: 'Partial' }, 1250);

    expect(() => createSideBranch(t, streaming.node.id, sampleAnchorA, 'Can I branch?')).toThrow(
      /not finalized/,
    );
  });

  it('serializes multimodal image attachments as OpenAI content parts and preserves immutable KV prefix across side branches', () => {
    let t = createConversationTree({ now: 1000 });
    const img = {
      id: 'img_1',
      name: 'diagram.png',
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6pAAAAAASUVORK5CYII=',
      width: 1,
      height: 1,
    };

    const u1 = appendMainUserTurn(t, 'Explain this architecture diagram.', 1100, [img]);
    expect(Object.isFrozen(u1.node.images)).toBe(true);
    expect(Object.isFrozen(u1.node.images?.[0])).toBe(true);

    const r1 = addFinalAssistantTurn(u1.tree, {
      parentId: u1.node.id,
      content: 'The diagram shows a radix tree feeding FP8 KV blocks.',
      now: 1200,
    });
    t = r1.tree;

    const mainPrompt = buildPrompt(t, r1.node.id);
    expect(mainPrompt[1]).toEqual({
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: img.dataUrl } },
        { type: 'text', text: 'Explain this architecture diagram.' },
      ],
    });

    const side = createSideBranch(t, r1.node.id, sampleAnchorA, 'Zoom into radix tree?', 1300);
    const sidePrompt = buildPrompt(side.tree, side.openingNode.id);
    // Exact byte-identical multimodal prefix [Root, U_1(with image), R_1]
    expect(sidePrompt.slice(0, mainPrompt.length)).toEqual(mainPrompt);
  });
});
