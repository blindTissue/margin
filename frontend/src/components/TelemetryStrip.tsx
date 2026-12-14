import { Activity, Brain, Cpu, Gauge, Timer, Zap } from 'lucide-react';
import type { TurnTelemetry } from '../core/types';

interface TelemetryStripProps {
  telemetry?: TurnTelemetry;
  status?: 'streaming' | 'final' | 'stopped' | 'error';
  compact?: boolean;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatRate(rate: number): string {
  return `${rate.toFixed(1)} tok/s`;
}

function cacheTone(hitRate: number | null): 'high' | 'mid' | 'low' {
  if (hitRate === null) return 'low';
  if (hitRate >= 0.65) return 'high';
  if (hitRate >= 0.2) return 'mid';
  return 'low';
}

export function TelemetryStrip({ telemetry, status, compact = false }: TelemetryStripProps) {
  if (!telemetry && status !== 'stopped') return null;

  const pct =
    telemetry?.cacheHitRate != null ? Math.round(telemetry.cacheHitRate * 100) : null;
  const tone = cacheTone(telemetry?.cacheHitRate ?? null);

  const hasReasoningRate = telemetry?.reasoningTokPerSec != null;
  const hasAnswerRate = telemetry?.answerTokPerSec != null;
  const hasFallbackRate = !hasReasoningRate && !hasAnswerRate && telemetry?.tokPerSec != null;

  return (
    <div className={`telemetry-strip ${compact ? 'telemetry-strip--compact' : ''}`}>
      {status === 'stopped' && <span className="telemetry-pill telemetry-pill--stopped">Stopped</span>}

      {telemetry && (
        <>
          {telemetry.ttftMs != null && (
            <span className="telemetry-pill" title="Time to first non-empty streamed token">
              <Zap size={11} />
              <span>{telemetry.ttftMs}ms TTFT</span>
            </span>
          )}

          {hasReasoningRate && (
            <span
              className="telemetry-pill telemetry-pill--reasoning-speed"
              title={`Reasoning decode throughput${telemetry.reasoningTokens != null ? ` (${telemetry.reasoningTokens} reasoning tok)` : ''}`}
            >
              <Brain size={11} />
              <span>Think {formatRate(telemetry.reasoningTokPerSec!)}</span>
            </span>
          )}

          {hasAnswerRate && (
            <span
              className="telemetry-pill telemetry-pill--answer-speed"
              title={`Non-reasoning (answer) decode throughput${telemetry.answerTokens != null ? ` (${telemetry.answerTokens} answer tok)` : ''}`}
            >
              <Activity size={11} />
              <span>
                {hasReasoningRate ? 'Answer ' : ''}
                {formatRate(telemetry.answerTokPerSec!)}
              </span>
            </span>
          )}

          {hasFallbackRate && (
            <span className="telemetry-pill telemetry-pill--answer-speed" title="Overall decode throughput">
              <Activity size={11} />
              <span>{formatRate(telemetry.tokPerSec!)}</span>
            </span>
          )}

          {pct != null && telemetry.promptTokens != null && telemetry.cachedTokens != null ? (
            <span
              className={`telemetry-pill telemetry-pill--cache-${tone}`}
              title="Prefix-cache hit rate reported by SGLang (cached_tokens / prompt_tokens)"
            >
              <Gauge size={11} />
              <span>
                {pct}% cached ({telemetry.cachedTokens}/{telemetry.promptTokens})
              </span>
            </span>
          ) : (
            <span className="telemetry-pill" title="Cache usage not reported by upstream">
              <Gauge size={11} />
              <span>cache n/a</span>
            </span>
          )}

          {telemetry.completionTokens != null && (
            <span className="telemetry-pill" title="Completion tokens generated">
              <span>{telemetry.completionTokens} tok</span>
            </span>
          )}

          <span className="telemetry-pill" title="Total turn latency">
            <Timer size={11} />
            <span>{formatDuration(telemetry.totalMs)}</span>
          </span>

          <span className="telemetry-pill" title="Reasoning effort setting for this turn">
            <span>effort: {telemetry.reasoningEffort}</span>
          </span>

          {!compact && (
            <span className="telemetry-pill telemetry-pill--model" title="Served model ID">
              <Cpu size={11} />
              <span>{telemetry.model}</span>
            </span>
          )}

          {telemetry.isMock && <span className="telemetry-pill telemetry-pill--mock">Mock</span>}
        </>
      )}
    </div>
  );
}
