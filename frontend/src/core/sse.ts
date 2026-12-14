import type { ChatMessage, ReasoningEffort, TurnTelemetry } from './types';

export interface StreamCompletionParams {
  messages: ChatMessage[];
  model: string;
  reasoningEffort: ReasoningEffort;
  upstreamBaseUrl?: string;
  signal?: AbortSignal;
  onDelta?: (delta: { contentDelta?: string; reasoningDelta?: string }) => void;
}

export interface StreamCompletionResult {
  content: string;
  reasoningContent: string;
  telemetry: TurnTelemetry;
  aborted: boolean;
}

export interface ModelsResponse {
  data: Array<{ id: string; object?: string }>;
}

interface RawSseChunk {
  model?: string;
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: {
      cached_tokens?: number;
    };
    cached_tokens?: number;
  };
}

export async function fetchAvailableModels(upstreamBaseUrl?: string): Promise<string[]> {
  const headers: Record<string, string> = {};
  if (upstreamBaseUrl && upstreamBaseUrl.trim()) {
    headers['X-Upstream-Base-URL'] = upstreamBaseUrl.trim();
  }
  const resp = await fetch('/api/v1/models', { headers });
  if (!resp.ok) {
    const text = await resp.text().catch(() => resp.statusText);
    throw new Error(`Failed to fetch models (${resp.status}): ${text}`);
  }
  const json = (await resp.json()) as ModelsResponse;
  return (json.data ?? []).map((item) => item.id).filter(Boolean);
}

/**
 * Streams chat completions from /api/v1/chat/completions over SSE,
 * measuring client-side TTFT and extracting SGLang prefix-cache usage metrics.
 */
export async function streamChatCompletion(
  params: StreamCompletionParams,
): Promise<StreamCompletionResult> {
  const startTime = performance.now();
  let ttftMs: number | null = null;
  let content = '';
  let reasoningContent = '';
  let resolvedModel = params.model;
  let promptTokens: number | null = null;
  let cachedTokens: number | null = null;
  let completionTokens: number | null = null;
  let aborted = false;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (params.upstreamBaseUrl && params.upstreamBaseUrl.trim()) {
    headers['X-Upstream-Base-URL'] = params.upstreamBaseUrl.trim();
  }

  let response: Response;
  try {
    response = await fetch('/api/v1/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: params.model,
        messages: params.messages,
        stream: true,
        stream_options: { include_usage: true },
        reasoning_effort: params.reasoningEffort,
      }),
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return {
        content,
        reasoningContent,
        aborted: true,
        telemetry: buildTelemetry({
          model: resolvedModel,
          ttftMs,
          totalMs: Math.round(performance.now() - startTime),
          promptTokens,
          cachedTokens,
          completionTokens,
          reasoningEffort: params.reasoningEffort,
        }),
      };
    }
    throw err;
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => response.statusText);
    throw new Error(`Upstream error (${response.status}): ${errText}`);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Response body is not readable as a stream');
  }

  const decoder = new TextDecoder();
  let buffer = '';

  const processEventBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payloadStr = trimmed.slice(5).trim();
      if (!payloadStr || payloadStr === '[DONE]') continue;

      let parsed: RawSseChunk;
      try {
        parsed = JSON.parse(payloadStr) as RawSseChunk;
      } catch {
        continue;
      }

      if (parsed.model) {
        resolvedModel = parsed.model;
      }

      const delta = parsed.choices?.[0]?.delta;
      if (delta) {
        const reasoningDelta = delta.reasoning_content ?? delta.reasoning ?? '';
        const contentDelta = delta.content ?? '';
        if ((reasoningDelta || contentDelta) && ttftMs === null) {
          ttftMs = Math.round(performance.now() - startTime);
        }
        if (reasoningDelta) {
          reasoningContent += reasoningDelta;
        }
        if (contentDelta) {
          content += contentDelta;
        }
        if (reasoningDelta || contentDelta) {
          params.onDelta?.({
            contentDelta: contentDelta || undefined,
            reasoningDelta: reasoningDelta || undefined,
          });
        }
      }

      if (parsed.usage) {
        if (typeof parsed.usage.prompt_tokens === 'number') {
          promptTokens = parsed.usage.prompt_tokens;
        }
        if (typeof parsed.usage.completion_tokens === 'number') {
          completionTokens = parsed.usage.completion_tokens;
        }
        const detailsCached = parsed.usage.prompt_tokens_details?.cached_tokens;
        if (typeof detailsCached === 'number') {
          cachedTokens = detailsCached;
        } else if (typeof parsed.usage.cached_tokens === 'number') {
          cachedTokens = parsed.usage.cached_tokens;
        }
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundaryIdx = buffer.indexOf('\n\n');
      while (boundaryIdx !== -1) {
        const eventBlock = buffer.slice(0, boundaryIdx);
        buffer = buffer.slice(boundaryIdx + 2);
        processEventBlock(eventBlock);
        boundaryIdx = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      processEventBlock(buffer);
    }
  } catch (err) {
    if (params.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      aborted = true;
    } else {
      throw err;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  return {
    content,
    reasoningContent,
    aborted,
    telemetry: buildTelemetry({
      model: resolvedModel,
      ttftMs,
      totalMs: Math.round(performance.now() - startTime),
      promptTokens,
      cachedTokens,
      completionTokens,
      reasoningEffort: params.reasoningEffort,
    }),
  };
}

function buildTelemetry(input: {
  model: string;
  ttftMs: number | null;
  totalMs: number;
  promptTokens: number | null;
  cachedTokens: number | null;
  completionTokens: number | null;
  reasoningEffort: ReasoningEffort;
}): TurnTelemetry {
  const cacheHitRate =
    input.promptTokens != null && input.promptTokens > 0 && input.cachedTokens != null
      ? Math.max(0, Math.min(1, input.cachedTokens / input.promptTokens))
      : null;

  return {
    model: input.model,
    ttftMs: input.ttftMs,
    totalMs: input.totalMs,
    promptTokens: input.promptTokens,
    cachedTokens: input.cachedTokens,
    completionTokens: input.completionTokens,
    cacheHitRate,
    reasoningEffort: input.reasoningEffort,
  };
}
