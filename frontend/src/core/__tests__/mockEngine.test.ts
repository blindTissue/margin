import { describe, expect, it } from 'vitest';
import {
  MockPrefixCache,
  createDemoConversationTree,
  streamMockCompletion,
} from '../mockEngine';
import {
  appendMainUserTurn,
  buildPrompt,
  createConversationTree,
  createSideBranch,
  finalizeAssistantNode,
  startAssistantTurn,
  updateStreamingAssistantNode,
} from '../tree';

describe('Mock Prefix-Trie Cache Simulator & Streaming Engine', () => {
  it('returns 0% cache hit on cold start and high cache hit on side & sibling branches off R_k', async () => {
    const cache = new MockPrefixCache();
    let tree = createConversationTree({ now: 1000 });
    const u1 = appendMainUserTurn(tree, 'Explain KV prefix caching in detail.', 1100);
    tree = u1.tree;

    const coldPrompt = buildPrompt(tree, u1.node.id);
    const coldRes = await streamMockCompletion({
      messages: coldPrompt,
      reasoningEffort: 'high',
      cache,
      fast: true,
    });

    expect(coldRes.telemetry.isMock).toBe(true);
    expect(coldRes.telemetry.cacheHitRate).toBe(0);
    expect(coldRes.telemetry.cachedTokens).toBe(0);
    expect(coldRes.telemetry.ttftMs!).toBeGreaterThanOrEqual(200);
    expect(coldRes.reasoningContent.length).toBeGreaterThan(0);

    // Finalize R_1
    const r1Start = startAssistantTurn(tree, { parentId: u1.node.id, now: 1200 });
    tree = updateStreamingAssistantNode(
      r1Start.tree,
      r1Start.node.id,
      { contentDelta: coldRes.content, reasoningDelta: coldRes.reasoningContent },
      1250,
    );
    tree = finalizeAssistantNode(tree, r1Start.node.id, {
      status: 'final',
      telemetry: coldRes.telemetry,
      now: 1300,
    });

    // Side branch A off R_1 -> high prefix cache hit & low simulated TTFT
    const sideA = createSideBranch(
      tree,
      r1Start.node.id,
      {
        quote: 'Exact RadixAttention Reuse',
        prefix: '1. ',
        suffix: ': Branching a side comment',
        textStart: 10,
        textEnd: 36,
      },
      'How large is the delta?',
      1400,
    );
    const sideARes = await streamMockCompletion({
      messages: buildPrompt(sideA.tree, sideA.openingNode.id),
      reasoningEffort: 'low',
      cache,
      fast: true,
    });

    expect(sideARes.telemetry.cacheHitRate!).toBeGreaterThan(0.7);
    expect(sideARes.telemetry.cachedTokens!).toBeGreaterThan(100);
    expect(sideARes.telemetry.ttftMs!).toBeLessThan(100);

    // Sibling branch B off the same R_1 -> also achieves high cache hit
    const sideB = createSideBranch(
      sideA.tree,
      r1Start.node.id,
      {
        quote: 'Isolated Sibling Explorations',
        prefix: '2. ',
        suffix: ': Multiple highlights',
        textStart: 50,
        textEnd: 81,
      },
      'Do siblings ever share prompts?',
      1500,
    );
    const sideBRes = await streamMockCompletion({
      messages: buildPrompt(sideB.tree, sideB.openingNode.id),
      reasoningEffort: 'off',
      cache,
      fast: true,
    });

    expect(sideBRes.telemetry.cacheHitRate!).toBeGreaterThan(0.7);
    expect(sideBRes.reasoningContent).toBe(''); // reasoningEffort: 'off'
  });

  it('creates a valid pre-seeded Demo Thread with warm side-comment cache telemetry', () => {
    const cache = new MockPrefixCache();
    const demo = createDemoConversationTree(cache);
    const branches = Object.values(demo.sideBranches);
    expect(branches).toHaveLength(1);
    const sideLeaf = demo.nodes[branches[0].leafId];
    expect(sideLeaf.role).toBe('assistant');
    expect(sideLeaf.telemetry?.cacheHitRate ?? 0).toBeGreaterThan(0.7);
    expect(sideLeaf.telemetry?.isMock).toBe(true);
  });
});
