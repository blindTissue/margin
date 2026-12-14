import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Search,
} from 'lucide-react';
import type { WebActivityEvent, WebSearchSource } from '../core/types';

interface WebActivityBlockProps {
  webActivity?: readonly WebActivityEvent[];
  isStreaming: boolean;
  hasAnswerContent: boolean;
  compact?: boolean;
}

function isSafeHttpUrl(url?: string): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function WebActivityBlock({
  webActivity,
  isStreaming,
  hasAnswerContent,
  compact = false,
}: WebActivityBlockProps) {
  const hasRunning = Boolean(webActivity?.some((ev) => ev.status === 'running'));
  const [isOpen, setIsOpen] = useState<boolean>(isStreaming && !hasAnswerContent);
  const wasStreamingRef = useRef<boolean>(isStreaming);

  useEffect(() => {
    if (isStreaming && (hasRunning || !hasAnswerContent)) {
      setIsOpen(true);
    } else if (wasStreamingRef.current && !isStreaming) {
      setIsOpen(false);
    }
    wasStreamingRef.current = isStreaming;
  }, [isStreaming, hasAnswerContent, hasRunning]);

  const sources = useMemo(() => {
    if (!webActivity) return [];
    const seen = new Set<string>();
    const list: WebSearchSource[] = [];
    for (const ev of webActivity) {
      if (
        ev.type === 'fetch_url' &&
        isSafeHttpUrl(ev.url) &&
        ev.status === 'done' &&
        !seen.has(ev.url)
      ) {
        seen.add(ev.url);
        list.push({ title: ev.title || getHostname(ev.url), url: ev.url });
      }
      if (ev.type === 'web_search' && ev.results) {
        for (const r of ev.results) {
          if (isSafeHttpUrl(r.url) && !seen.has(r.url)) {
            seen.add(r.url);
            list.push(r);
          }
        }
      }
    }
    return list;
  }, [webActivity]);

  if (!webActivity || webActivity.length === 0) {
    return null;
  }

  const searchCount = webActivity.filter((ev) => ev.type === 'web_search').length;
  const fetchCount = webActivity.filter((ev) => ev.type === 'fetch_url').length;
  const activeEvent = [...webActivity].reverse().find((ev) => ev.status === 'running');

  let summaryText = 'Web activity';
  if (activeEvent) {
    if (activeEvent.type === 'web_search') {
      summaryText = `Searching "${(activeEvent.query ?? '').slice(0, 40)}"…`;
    } else if (activeEvent.type === 'fetch_url') {
      summaryText = `Reading ${getHostname(activeEvent.url ?? '')}…`;
    }
  } else {
    const parts: string[] = [];
    if (searchCount > 0) parts.push(`${searchCount} ${searchCount === 1 ? 'search' : 'searches'}`);
    if (fetchCount > 0) parts.push(`${fetchCount} ${fetchCount === 1 ? 'page' : 'pages'}`);
    if (sources.length > 0 && parts.length === 0) {
      parts.push(`${sources.length} ${sources.length === 1 ? 'source' : 'sources'}`);
    }
    summaryText = parts.length > 0 ? `Web · ${parts.join(' · ')}` : 'Web activity';
  }

  return (
    <div className={`web-activity-block ${compact ? 'web-activity-block--compact' : ''}`}>
      <button
        type="button"
        className="web-activity-toggle"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
      >
        <span className="web-activity-toggle-left">
          <Globe size={13} />
          <span>{summaryText}</span>
          {activeEvent && <span className="pulse-dot" />}
        </span>
        {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>

      {isOpen && (
        <div className="web-activity-body">
          <ul className="web-activity-steps">
            {webActivity.map((ev) => (
              <li key={ev.id} className={`web-step web-step--${ev.status}`}>
                <span className="web-step-icon">
                  {ev.status === 'running' ? (
                    <Loader2 size={12} className="spin" />
                  ) : ev.status === 'error' ? (
                    <AlertCircle size={12} />
                  ) : ev.type === 'web_search' ? (
                    <Search size={12} />
                  ) : (
                    <FileText size={12} />
                  )}
                </span>
                <span className="web-step-text">
                  {ev.type === 'web_search' ? (
                    <>
                      Search: <strong>{ev.query}</strong>
                      {ev.status === 'done' && ev.results && (
                        <span className="web-step-meta"> ({ev.results.length} results)</span>
                      )}
                    </>
                  ) : ev.type === 'fetch_url' ? (
                    <>
                      Read:{' '}
                      {isSafeHttpUrl(ev.url) ? (
                        <a
                          href={ev.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="web-step-link"
                        >
                          {ev.title || getHostname(ev.url)}
                        </a>
                      ) : ev.url ? (
                        <span>{ev.title || ev.url}</span>
                      ) : (
                        <span>page</span>
                      )}
                      {ev.status === 'done' && ev.charCount != null && (
                        <span className="web-step-meta">
                          {' '}
                          ({Math.round(ev.charCount / 100) / 10}k chars)
                        </span>
                      )}
                    </>
                  ) : (
                    <span>Web error</span>
                  )}
                  {ev.error && <span className="web-step-error"> — {ev.error}</span>}
                </span>
              </li>
            ))}
          </ul>

          {sources.length > 0 && (
            <div className="web-sources-row">
              {sources.slice(0, 6).map((src) => (
                <a
                  key={src.url}
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="web-source-chip"
                  title={src.title}
                >
                  <span className="web-source-host">{getHostname(src.url)}</span>
                  <span className="web-source-title">{src.title}</span>
                  <ExternalLink size={10} />
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
