import {
  appendMainUserTurn,
  buildPrompt,
  createConversationTree,
  createSideBranch,
  extractSideOpeningQuestion,
  finalizeAssistantNode,
  getChatMessageText,
  startAssistantTurn,
  updateStreamingAssistantNode,
} from './tree';
import type {
  ChatMessage,
  ConversationTree,
  ReasoningEffort,
  TurnTelemetry,
  WebActivityEvent,
} from './types';

export const MOCK_MODEL_NAME = 'Qwen4-35B-A3B (Mock)';

interface TrieNode {
  children: Map<string, TrieNode>;
}

/**
 * Lightweight in-memory radix/prefix-trie KV cache simulator over buildPrompt messages.
 * Tokenizes each serialized ChatMessage deterministically so identical [Root .. R_k] prefixes
 * achieve realistic high cache hit rates, while cold starts report ~0% cached tokens.
 */
export class MockPrefixCache {
  private root: TrieNode = { children: new Map() };

  reset(): void {
    this.root = { children: new Map() };
  }

  private tokenizePrompt(messages: ChatMessage[]): string[] {
    const tokens: string[] = [];
    for (const msg of messages) {
      tokens.push(`<|im_start|>${msg.role}`);
      if (typeof msg.content === 'string') {
        const words = msg.content.match(/\S+|\s+/g) ?? [];
        for (const piece of words) {
          if (piece.length <= 5) {
            tokens.push(piece);
          } else {
            for (let i = 0; i < piece.length; i += 4) {
              tokens.push(piece.slice(i, i + 4));
            }
          }
        }
      } else {
        for (const part of msg.content) {
          if (part.type === 'image_url') {
            // Represent each image deterministically as a fixed block of vision tokens
            const url = part.image_url.url;
            const sig = `${url.length}:${url.slice(0, 32)}:${url.slice(-24)}`;
            for (let i = 0; i < 64; i += 1) {
              tokens.push(`<|img:${sig}:${i}|>`);
            }
          } else {
            const words = part.text.match(/\S+|\s+/g) ?? [];
            for (const piece of words) {
              if (piece.length <= 5) {
                tokens.push(piece);
              } else {
                for (let i = 0; i < piece.length; i += 4) {
                  tokens.push(piece.slice(i, i + 4));
                }
              }
            }
          }
        }
      }
      tokens.push('<|im_end|>');
    }
    return tokens;
  }

  /**
   * Looks up the longest cached token prefix, then inserts the full prompt + reply into the trie
   * (modeling SGLang RadixAttention caching the prompt & generated tokens).
   */
  evaluateAndInsert(
    messages: ChatMessage[],
    completionText?: string,
  ): {
    promptTokens: number;
    cachedTokens: number;
    cacheHitRate: number;
    simulatedTtftMs: number;
  } {
    const promptTokensList = this.tokenizePrompt(messages);
    let node = this.root;
    let matched = 0;

    for (const tok of promptTokensList) {
      const next = node.children.get(tok);
      if (!next) break;
      node = next;
      matched += 1;
    }

    // Insert full prompt tokens into trie
    let insertNode = this.root;
    for (const tok of promptTokensList) {
      let child = insertNode.children.get(tok);
      if (!child) {
        child = { children: new Map() };
        insertNode.children.set(tok, child);
      }
      insertNode = child;
    }

    // Also insert the assistant reply tokens so subsequent turns branching off R_k hit the full prefix
    if (completionText) {
      const replyTokens = this.tokenizePrompt([{ role: 'assistant', content: completionText }]);
      for (const tok of replyTokens) {
        let child = insertNode.children.get(tok);
        if (!child) {
          child = { children: new Map() };
          insertNode.children.set(tok, child);
        }
        insertNode = child;
      }
    }

    const promptTokens = Math.max(1, promptTokensList.length);
    const cachedTokens = matched;
    const cacheHitRate = Math.max(0, Math.min(1, cachedTokens / promptTokens));
    // Realistic TTFT: ~42–58ms on warm prefix hit vs ~260–340ms cold
    const jitter = (promptTokens * 7) % 18;
    const simulatedTtftMs =
      cacheHitRate >= 0.5 ? 42 + jitter : Math.round(265 + (1 - cacheHitRate) * 70 + jitter);

    return {
      promptTokens,
      cachedTokens,
      cacheHitRate,
      simulatedTtftMs,
    };
  }
}

export const sharedMockPrefixCache = new MockPrefixCache();

function buildMockResponse(
  messages: ChatMessage[],
  reasoningEffort: ReasoningEffort,
  isCondense: boolean,
): { reasoning: string; content: string } {
  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
  const lastUser = lastUserMsg ? getChatMessageText(lastUserMsg.content) : '';
  const lastUserImageCount =
    lastUserMsg && Array.isArray(lastUserMsg.content)
      ? lastUserMsg.content.filter((p) => p.type === 'image_url').length
      : 0;

  if (isCondense) {
    const sideAsstMsg = [...messages].reverse().find((m) => m.role === 'assistant');
    const sideAssistant = sideAsstMsg ? getChatMessageText(sideAsstMsg.content) : '';
    const firstSentence = sideAssistant
      .replace(/[#`*]/g, '')
      .split(/(?<=[.!?])\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .join(' ');
    return {
      reasoning:
        reasoningEffort === 'off'
          ? ''
          : 'Reviewing the side-branch exchange on top of the hot KV prefix to synthesize a compact 1–2 sentence takeaway.',
      content:
        firstSentence ||
        'Keep the shared prefix immutable and append only the concise takeaway at the active main leaf so prior KV blocks stay cached.',
    };
  }

  if (lastUser.startsWith('[Side comment on highlighted passage]')) {
    const quoteMatch = lastUser.match(/Highlighted text:\s*"([^"]+)"/);
    const quote = quoteMatch?.[1] ?? 'the selected passage';
    const question = extractSideOpeningQuestion(lastUser);
    const imageLine =
      lastUserImageCount > 0
        ? `- **Attached ${lastUserImageCount === 1 ? 'image' : 'images'}:** Received ${lastUserImageCount} image attachment(s) alongside this side question; vision tokens are appended cleanly after the cached \`[Root .. R_k]\` prefix.`
        : null;

    return {
      reasoning:
        reasoningEffort === 'off'
          ? ''
          : `Inspecting the highlighted span "${quote.slice(0, 48)}" anchored on R_k${lastUserImageCount > 0 ? ` along with ${lastUserImageCount} attached image(s)` : ''}. Since [Root .. R_k] is byte-identical in the prefix cache, I can answer "${question.slice(0, 48)}" concisely without touching the main thread.`,
      content: [
        `Regarding **"${quote}"**:`,
        '',
        `- **Direct answer:** ${question.length > 6 ? `In the context of your question (*${question}*), this mechanism` : 'This mechanism'} keeps the prefix \`[Root .. R_k]\` byte-identical in SGLang's RadixAttention tree, so the GPU only prefills the small side-comment delta.`,
        ...(imageLine ? [imageLine] : []),
        '- **Practical trade-off:** Leaving this card open costs zero extra tokens in the main thread; you can **Resolve** to collapse it, **Merge to Main** to append a concise takeaway at `mainLeafId`, or **Promote to Main** for an O(1) pointer swap.',
      ].join('\n'),
    };
  }

  const hasMerge = messages.some((m) => getChatMessageText(m.content).startsWith('[Side-note takeaway on '));
  if (hasMerge) {
    return {
      reasoning:
        reasoningEffort === 'off'
          ? ''
          : 'Notice the append-only [Side-note takeaway] message at the tail of the prompt. Because R_1..R_n were never mutated, the entire conversation prefix remains warm in the radix tree.',
      content: [
        '### Incorporating the Merged Takeaway',
        '',
        'Great—incorporating the merged side-note into the main thread while preserving all earlier turns `R_1..R_n` verbatim:',
        '',
        '1. **Zero prefix invalidation:** Earlier assistant turns stay byte-identical, so the cache hit rate stays high even after merging.',
        '2. **Focused next steps:** We can continue refining the architecture below or highlight any specific sentence here to open another sibling margin thread.',
        '',
        '```ts',
        'const nextPrompt = buildPrompt(tree, tree.mainLeafId);',
        '// [Root, U1, R1, ..., MergeTakeaway, U_next]',
        '```',
      ].join('\n'),
    };
  }

  if (lastUserImageCount > 0) {
    return {
      reasoning:
        reasoningEffort === 'off'
          ? ''
          : `Inspecting ${lastUserImageCount} attached image(s) through the vision encoder alongside the text prompt.`,
      content: [
        `### Image Analysis (${lastUserImageCount} ${lastUserImageCount === 1 ? 'image' : 'images'} received)`,
        '',
        `Received **${lastUserImageCount}** multimodal image attachment(s)${lastUser ? ` with your prompt: *"${lastUser.slice(0, 80)}"*` : ''}.`,
        '',
        '- In **Live SGLang** mode, these image attachments are sent as OpenAI `image_url` content parts directly to `Qwen4-35B-A3B`’s vision encoder.',
        '- Because image data URLs are frozen on the immutable user node, branching side comments off this reply reuses the exact cached vision + text KV prefix.',
      ].join('\n'),
    };
  }

  return {
    reasoning:
      reasoningEffort === 'off'
        ? ''
        : `Planning a structured response with reasoning_effort=${reasoningEffort}. Explaining the prefix-tree architecture and KV-cache reuse with clear sections that are easy to highlight and annotate.`,
    content: [
      `### Exploring: ${lastUser.slice(0, 64) || 'RadixAttention & Prefix-Tree Chat'}`,
      '',
      'In a **prefix-tree conversation model**, every assistant reply `R_k` becomes immutable the moment streaming finishes. That design unlocks three properties when serving `Qwen4-35B-A3B` on SGLang:',
      '',
      '1. **Exact RadixAttention Reuse:** Branching a side comment from `R_k` sends the exact byte-identical prefix `[Root .. R_k]`, turning a multi-kilotoken prefill into a tiny delta prefill.',
      '2. **Isolated Sibling Explorations:** Multiple highlights on `R_k` create independent sibling subtrees. They share the warm KV blocks of `[Root .. R_k]` without cross-contaminating each other’s context.',
      '3. **Append-Only Merges & O(1) Promotion:** Merging distills a short takeaway appended at `mainLeafId` (never editing `R_k`), while promoting swaps `mainLeafId` in O(1) with zero LLM calls.',
      '',
      '```python',
      '# SGLang server with FP8 KV cache + prefix cache reporting (DGX Spark GB10 / sm_121)',
      'python3 -m sglang.launch_server \\',
      '  --model-path Qwen/Qwen4-35B-A3B \\',
      '  --kv-cache-dtype fp8_e5m2 \\',
      '  --enable-cache-report \\',
      '  --port 30000',
      '```',
      '',
      '> **Tip:** Highlight any phrase in this reply—such as *Exact RadixAttention Reuse* or *Isolated Sibling Explorations*—to open a Google Docs–style margin thread and watch the cache hit rate jump.',
    ].join('\n'),
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function streamMockCompletion(params: {
  messages: ChatMessage[];
  reasoningEffort: ReasoningEffort;
  webSearch?: boolean;
  isCondense?: boolean;
  cache?: MockPrefixCache;
  signal?: AbortSignal;
  fast?: boolean;
  onDelta?: (delta: {
    contentDelta?: string;
    reasoningDelta?: string;
    webEvent?: WebActivityEvent;
  }) => void;
}): Promise<{
  content: string;
  reasoningContent: string;
  telemetry: TurnTelemetry;
  aborted: boolean;
}> {
  const cache = params.cache ?? sharedMockPrefixCache;
  const generated = buildMockResponse(
    params.messages,
    params.reasoningEffort,
    Boolean(params.isCondense),
  );
  const lastUserMsg = [...params.messages].reverse().find((m) => m.role === 'user');
  const lastUserText = lastUserMsg ? getChatMessageText(lastUserMsg.content) : '';
  const mockQuery = lastUserText.replace(/\s+/g, ' ').trim().slice(0, 72) || 'SGLang RadixAttention';

  const finalGeneratedContent = params.webSearch
    ? [
        generated.content,
        '',
        '**Sources consulted (Mock Web Agent):**',
        '- [SGLang RadixAttention Blog](https://www.lmsys.org/blog/2024-01-17-sglang/)',
        '- [RadixAttention Paper (arXiv)](https://arxiv.org/abs/2312.07104)',
      ].join('\n')
    : generated.content;

  const cacheStats = cache.evaluateAndInsert(params.messages, finalGeneratedContent);
  const startTime = performance.now();
  let firstReasoningTime: number | null = null;
  let lastReasoningTime: number | null = null;
  let firstContentTime: number | null = null;
  let lastContentTime: number | null = null;
  let content = '';
  let reasoningContent = '';
  let aborted = false;

  const ttftWait = params.fast ? 5 : Math.min(cacheStats.simulatedTtftMs, 340);
  const tokenDelay = params.fast ? 1 : 14;

  try {
    await sleep(ttftWait, params.signal);

    if (params.webSearch && !params.isCondense) {
      const searchId = `mock_search_${Date.now()}`;
      const fetchId = `mock_fetch_${Date.now()}`;
      const mockResults = [
        {
          title: 'Fast and Expressive LLM Inference with RadixAttention and SGLang',
          url: 'https://www.lmsys.org/blog/2024-01-17-sglang/',
          snippet: 'RadixAttention automatically reuses KV cache across multi-turn and branching LLM programs.',
        },
        {
          title: 'SGLang: Efficient Execution of Structured Language Model Programs (arXiv)',
          url: 'https://arxiv.org/abs/2312.07104',
          snippet: 'Technical paper detailing RadixAttention prefix caching and LRU eviction.',
        },
      ];
      params.onDelta?.({
        webEvent: {
          id: searchId,
          type: 'web_search',
          status: 'running',
          query: mockQuery,
        },
      });
      await sleep(params.fast ? 5 : 40, params.signal);
      params.onDelta?.({
        webEvent: {
          id: searchId,
          type: 'web_search',
          status: 'done',
          query: mockQuery,
          provider: 'mock',
          results: mockResults,
        },
      });
      params.onDelta?.({
        webEvent: {
          id: fetchId,
          type: 'fetch_url',
          status: 'running',
          url: mockResults[0].url,
        },
      });
      await sleep(params.fast ? 5 : 40, params.signal);
      params.onDelta?.({
        webEvent: {
          id: fetchId,
          type: 'fetch_url',
          status: 'done',
          url: mockResults[0].url,
          title: mockResults[0].title,
          charCount: 4210,
          truncated: false,
        },
      });
    }

    if (generated.reasoning) {
      const reasoningChunks = generated.reasoning.match(/\S+\s*/g) ?? [generated.reasoning];
      for (const chunk of reasoningChunks) {
        const now = performance.now();
        if (firstReasoningTime === null) firstReasoningTime = now;
        lastReasoningTime = now;
        reasoningContent += chunk;
        params.onDelta?.({ reasoningDelta: chunk });
        await sleep(tokenDelay, params.signal);
      }
    }

    const contentChunks = finalGeneratedContent.match(/\S+\s*|\n/g) ?? [finalGeneratedContent];
    for (const chunk of contentChunks) {
      const now = performance.now();
      if (firstContentTime === null) firstContentTime = now;
      lastContentTime = now;
      content += chunk;
      params.onDelta?.({ contentDelta: chunk });
      await sleep(tokenDelay, params.signal);
    }
  } catch (err) {
    if (params.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      aborted = true;
    } else {
      throw err;
    }
  }

  const endTime = performance.now();
  const reasoningTokens = reasoningContent ? Math.max(1, Math.ceil(reasoningContent.length / 4)) : 0;
  const answerTokens = content ? Math.max(1, Math.ceil(content.length / 4)) : 0;
  const completionTokens = Math.max(1, reasoningTokens + answerTokens);
  const elapsedMs = Math.round(endTime - startTime);
  const totalMs = Math.max(cacheStats.simulatedTtftMs + 20, elapsedMs);
  const round1 = (v: number) => Math.round(v * 10) / 10;

  const reasoningMs =
    firstReasoningTime !== null
      ? Math.max(1, (firstContentTime ?? lastReasoningTime ?? endTime) - firstReasoningTime)
      : null;
  const answerMs =
    firstContentTime !== null ? Math.max(1, (lastContentTime ?? endTime) - firstContentTime) : null;
  const decodeMs = Math.max(1, totalMs - cacheStats.simulatedTtftMs);

  return {
    content,
    reasoningContent,
    aborted,
    telemetry: {
      model: MOCK_MODEL_NAME,
      ttftMs: cacheStats.simulatedTtftMs,
      totalMs,
      promptTokens: cacheStats.promptTokens,
      cachedTokens: cacheStats.cachedTokens,
      completionTokens,
      reasoningTokens,
      answerTokens,
      tokPerSec: round1(completionTokens / (decodeMs / 1000)),
      reasoningTokPerSec:
        reasoningTokens > 0 && reasoningMs ? round1(reasoningTokens / (reasoningMs / 1000)) : null,
      answerTokPerSec:
        answerTokens > 0 && answerMs ? round1(answerTokens / (answerMs / 1000)) : null,
      cacheHitRate: cacheStats.cacheHitRate,
      reasoningEffort: params.reasoningEffort,
      isMock: true,
    },
  };
}

/**
 * Creates a ready-to-explore demo thread in Mock mode with warm prefix cache entries,
 * an immutable R_1 assistant reply, and a pre-anchored side-comment branch showing high KV reuse.
 */
export function createDemoConversationTree(cache: MockPrefixCache = sharedMockPrefixCache): ConversationTree {
  const baseTime = Date.now() - 120_000;
  let tree = createConversationTree({
    title: 'RadixAttention & Prefix-Tree Demo',
    now: baseTime,
  });

  const u1 = appendMainUserTurn(
    tree,
    'Explain how margin-chat preserves SGLang KV-prefix cacheability when branching side comments and merging takeaways.',
    baseTime + 1000,
  );
  tree = u1.tree;

  const r1Start = startAssistantTurn(tree, { parentId: u1.node.id, now: baseTime + 2000 });
  tree = r1Start.tree;

  const r1Content = [
    '### How `margin-chat` Preserves SGLang KV-Prefix Cacheability',
    '',
    'Traditional chat UIs store turns in a flat mutable `messages[]` array. Editing an earlier message or splicing notes into history invalidates every downstream KV block in SGLang’s RadixAttention tree.',
    '',
    'Instead, `margin-chat` models the conversation as an **immutable prefix tree**:',
    '',
    '1. **Immutable Finalized Nodes (`R_k`):** Once an assistant message `R_k` finishes streaming, its text is frozen forever. Highlights are rendered via non-mutating DOM range overlays (`CSS.highlights`), never by injecting markup into `R_k.content`.',
    '2. **Direct Branching from `R_k`:** Highlighting a passage in `R_k` attaches the side-thread user node directly to `parentId = R_k.id`. That means the side branch sends the exact byte-identical prefix `[Root .. R_k]`, hitting SGLang’s radix cache immediately.',
    '3. **Append-Only Merge & O(1) Promote:** Merging a side thread appends a concise takeaway at `mainLeafId` (keeping `R_1..R_n` untouched), while promoting performs a zero-cost pointer swap with lossless branch switching.',
    '',
    '```ts',
    'const prompt = buildPrompt(tree, sideBranch.leafId);',
    '// Shared prefix [Root .. R_k] is 100% byte-identical across main & all sibling branches',
    '```',
  ].join('\n');

  const r1Reasoning =
    'Structuring a clear architectural explanation covering immutable finalized nodes, direct branching from R_k, sibling isolation, and append-only merges.';

  const coldStats = cache.evaluateAndInsert(buildPrompt(tree, u1.node.id), r1Content);
  tree = updateStreamingAssistantNode(
    tree,
    r1Start.node.id,
    { contentDelta: r1Content, reasoningDelta: r1Reasoning },
    baseTime + 2500,
  );
  tree = finalizeAssistantNode(tree, r1Start.node.id, {
    status: 'final',
    telemetry: {
      model: MOCK_MODEL_NAME,
      ttftMs: coldStats.simulatedTtftMs,
      totalMs: coldStats.simulatedTtftMs + 420,
      promptTokens: coldStats.promptTokens,
      cachedTokens: coldStats.cachedTokens,
      completionTokens: Math.ceil((r1Content.length + r1Reasoning.length) / 4),
      reasoningTokens: Math.ceil(r1Reasoning.length / 4),
      answerTokens: Math.ceil(r1Content.length / 4),
      tokPerSec: 68.4,
      reasoningTokPerSec: 54.2,
      answerTokPerSec: 74.8,
      cacheHitRate: coldStats.cacheHitRate,
      reasoningEffort: 'high',
      isMock: true,
    },
    now: baseTime + 3000,
  });

  // Pre-seed a realistic side comment anchored on R_1 demonstrating warm KV cache reuse
  const targetQuote = 'non-mutating DOM range overlays';
  const renderedLikeText = r1Content.replace(/[#`*]/g, '');
  const idx = renderedLikeText.indexOf(targetQuote);
  const anchor = {
    quote: targetQuote,
    prefix: idx >= 0 ? renderedLikeText.slice(Math.max(0, idx - 40), idx) : 'Highlights are rendered via ',
    suffix:
      idx >= 0
        ? renderedLikeText.slice(idx + targetQuote.length, idx + targetQuote.length + 40)
        : ' (CSS.highlights), never by injecting',
    textStart: Math.max(0, idx),
    textEnd: Math.max(targetQuote.length, idx + targetQuote.length),
  };

  const side1 = createSideBranch(
    tree,
    r1Start.node.id,
    anchor,
    'What happens in browsers without CSS.highlights support?',
    baseTime + 5000,
  );
  tree = side1.tree;

  const sideAsstStart = startAssistantTurn(tree, {
    parentId: side1.openingNode.id,
    branchId: side1.branch.id,
    now: baseTime + 5200,
  });
  tree = sideAsstStart.tree;

  const sideReply =
    'When `CSS.highlights` is unavailable, `margin-chat` falls back to `Range.getClientRects()` geometric overlays behind the text—never mutating `R_k.content`.';
  const warmStats = cache.evaluateAndInsert(buildPrompt(tree, side1.openingNode.id), sideReply);

  tree = updateStreamingAssistantNode(
    tree,
    sideAsstStart.node.id,
    {
      reasoningDelta: 'Answering concisely on top of the warm [Root .. R_1] prefix.',
      contentDelta: sideReply,
    },
    baseTime + 5400,
  );
  tree = finalizeAssistantNode(tree, sideAsstStart.node.id, {
    status: 'final',
    telemetry: {
      model: MOCK_MODEL_NAME,
      ttftMs: warmStats.simulatedTtftMs,
      totalMs: warmStats.simulatedTtftMs + 140,
      promptTokens: warmStats.promptTokens,
      cachedTokens: warmStats.cachedTokens,
      completionTokens: Math.ceil((sideReply.length + 64) / 4),
      reasoningTokens: 16,
      answerTokens: Math.ceil(sideReply.length / 4),
      tokPerSec: 76.2,
      reasoningTokPerSec: 61.5,
      answerTokPerSec: 82.4,
      cacheHitRate: warmStats.cacheHitRate,
      reasoningEffort: 'low',
      isMock: true,
    },
    now: baseTime + 5600,
  });

  return tree;
}
