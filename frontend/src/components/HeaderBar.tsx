import { useEffect, useState } from 'react';
import {
  FlaskConical,
  Gauge,
  GitBranch,
  MessageSquareQuote,
  Monitor,
  Moon,
  PanelLeft,
  Pencil,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { AppSettings, ThemePreference } from '../core/storage';
import type { ConversationCacheStats } from '../core/tree';
import type { SglangConnectionState } from '../hooks/useSglangConnection';

interface HeaderBarProps {
  title: string;
  onRenameTitle?: (title: string) => void;
  cacheStats?: ConversationCacheStats;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  marginItemCount: number;
  marginRailOpen: boolean;
  onToggleMarginRail: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onCycleTheme?: () => void;
  connection: SglangConnectionState;
  onLoadDemoThread: () => void;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return String(tokens);
}

const THEME_CYCLE: ThemePreference[] = ['system', 'light', 'dark'];

export function HeaderBar({
  title,
  onRenameTitle,
  cacheStats,
  sidebarOpen,
  onToggleSidebar,
  marginItemCount,
  marginRailOpen,
  onToggleMarginRail,
  inspectorOpen,
  onToggleInspector,
  settings,
  onUpdateSettings,
  onCycleTheme,
  connection,
  onLoadDemoThread,
}: HeaderBarProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(title);

  useEffect(() => {
    setTitleDraft(title);
    setEditingTitle(false);
  }, [title]);

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== title) {
      onRenameTitle?.(trimmed);
    } else {
      setTitleDraft(title);
    }
    setEditingTitle(false);
  };

  const nextTheme = (): ThemePreference => {
    const idx = THEME_CYCLE.indexOf(settings.theme);
    return THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
  };

  const themeLabel =
    settings.theme === 'dark' ? 'Dark' : settings.theme === 'light' ? 'Light' : 'Auto';

  const kvPct =
    cacheStats?.overallCacheHitRate != null
      ? Math.round(cacheStats.overallCacheHitRate * 100)
      : null;
  const kvTone =
    cacheStats?.overallCacheHitRate == null
      ? 'low'
      : cacheStats.overallCacheHitRate >= 0.65
        ? 'high'
        : cacheStats.overallCacheHitRate >= 0.2
          ? 'mid'
          : 'low';

  return (
    <header className="header-bar">
      <div className="header-left">
        <button
          type="button"
          className={`icon-btn ${sidebarOpen ? 'icon-btn--active' : ''}`}
          onClick={onToggleSidebar}
          title={sidebarOpen ? 'Hide conversations sidebar' : 'Show conversations sidebar'}
          aria-label="Toggle conversations sidebar"
        >
          <PanelLeft size={17} />
        </button>

        <div className="brand-lockup">
          <span className="brand-dot" />
          <span className="brand-name">margin-chat</span>
        </div>

        <span className="header-divider" />
        {editingTitle && onRenameTitle ? (
          <input
            type="text"
            className="header-title-input"
            value={titleDraft}
            autoFocus
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitTitle();
              } else if (e.key === 'Escape') {
                setTitleDraft(title);
                setEditingTitle(false);
              }
            }}
            aria-label="Conversation title"
          />
        ) : (
          <div className="header-title-wrap">
            <h1
              className="header-title"
              title={onRenameTitle ? `${title} (click to rename)` : title}
              onDoubleClick={() => {
                if (onRenameTitle) {
                  setTitleDraft(title);
                  setEditingTitle(true);
                }
              }}
            >
              {title}
            </h1>
            {onRenameTitle && (
              <button
                type="button"
                className="icon-btn icon-btn--sm header-rename-btn"
                onClick={() => {
                  setTitleDraft(title);
                  setEditingTitle(true);
                }}
                title="Rename conversation"
                aria-label="Rename conversation"
              >
                <Pencil size={12} />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="header-right">
        {cacheStats && cacheStats.measuredTurns > 0 && kvPct != null && (
          <button
            type="button"
            className={`kv-summary-pill kv-summary-pill--${kvTone}`}
            onClick={onToggleInspector}
            title={`Conversation KV-prefix reuse: ${cacheStats.totalCachedTokens.toLocaleString()} / ${cacheStats.totalPromptTokens.toLocaleString()} prompt tokens cached across ${cacheStats.measuredTurns} ${cacheStats.measuredTurns === 1 ? 'turn' : 'turns'}${cacheStats.avgTtftMs != null ? ` · avg ${cacheStats.avgTtftMs}ms TTFT` : ''}. Click to open Tree Inspector.`}
          >
            <Gauge size={12} />
            <span>
              KV {kvPct}% · {formatCompactTokens(cacheStats.totalCachedTokens)} saved
            </span>
          </button>
        )}

        <div className="mode-toggle" role="group" aria-label="Execution mode">
          <button
            type="button"
            className={`mode-toggle-btn ${!settings.mockMode ? 'mode-toggle-btn--active' : ''}`}
            onClick={() => onUpdateSettings({ mockMode: false })}
          >
            Live
          </button>
          <button
            type="button"
            className={`mode-toggle-btn ${settings.mockMode ? 'mode-toggle-btn--active' : ''}`}
            onClick={() => onUpdateSettings({ mockMode: true })}
          >
            <FlaskConical size={12} />
            <span>Mock</span>
          </button>
        </div>

        {settings.mockMode && (
          <button
            type="button"
            className="pill-btn pill-btn--accent"
            onClick={onLoadDemoThread}
            title="Load a pre-populated thread with a warm prefix cache and margin comment"
          >
            <Sparkles size={13} />
            <span>Load Demo Thread</span>
          </button>
        )}

        <div className="settings-anchor">
          <button
            type="button"
            className={`status-pill status-pill--${connection.status}`}
            onClick={() => setSettingsOpen((prev) => !prev)}
            title="Configure SGLang upstream URL and model"
          >
            {connection.status === 'connected' && <Wifi size={13} />}
            {connection.status === 'offline' && <WifiOff size={13} />}
            {connection.status === 'checking' && <RefreshCw size={13} className="spin" />}
            {connection.status === 'mock' && <FlaskConical size={13} />}
            <span className="status-pill-text">
              {connection.status === 'mock'
                ? 'Mock Engine'
                : connection.status === 'connected'
                  ? connection.activeModel
                  : connection.status === 'checking'
                    ? 'Connecting…'
                    : 'SGLang Offline'}
            </span>
            <Settings size={12} />
          </button>

          {settingsOpen && (
            <div className="settings-popover" role="dialog" aria-label="SGLang Settings">
              <div className="settings-popover-header">
                <strong>SGLang Backend Settings</strong>
                <button
                  type="button"
                  className="icon-btn icon-btn--sm"
                  onClick={() => setSettingsOpen(false)}
                  aria-label="Close settings"
                >
                  <X size={14} />
                </button>
              </div>

              <label className="settings-field">
                <span>Upstream Base URL</span>
                <input
                  type="text"
                  value={settings.upstreamBaseUrl}
                  onChange={(e) => onUpdateSettings({ upstreamBaseUrl: e.target.value })}
                  placeholder="http://localhost:30000/v1"
                />
              </label>

              <label className="settings-field">
                <span>Model Override (optional)</span>
                <input
                  type="text"
                  value={settings.modelOverride}
                  onChange={(e) => onUpdateSettings({ modelOverride: e.target.value })}
                  placeholder={connection.models[0] || 'Auto-discovered from /v1/models'}
                />
              </label>

              <label className="settings-field">
                <span>API Key (optional, Bearer token)</span>
                <input
                  type="password"
                  value={settings.apiKey}
                  onChange={(e) => onUpdateSettings({ apiKey: e.target.value })}
                  placeholder="Optional — for OpenAI, OpenRouter, vLLM, etc."
                  autoComplete="off"
                />
              </label>

              {connection.models.length > 0 && !settings.mockMode && (
                <div className="settings-discovered">
                  <span className="settings-label">Discovered models:</span>
                  <div className="settings-model-chips">
                    {connection.models.map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={`chip-btn ${connection.activeModel === m ? 'chip-btn--active' : ''}`}
                        onClick={() => onUpdateSettings({ modelOverride: m })}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {connection.error && !settings.mockMode && (
                <p className="settings-error">
                  {connection.error} — Switch to <strong>Mock</strong> mode to explore offline.
                </p>
              )}

              <div className="settings-footer">
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void connection.refresh()}
                  disabled={settings.mockMode}
                >
                  <RefreshCw size={12} />
                  <span>Check Connection</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {marginItemCount > 0 && (
          <button
            type="button"
            className={`pill-btn ${marginRailOpen ? 'pill-btn--active' : ''}`}
            onClick={onToggleMarginRail}
            title={marginRailOpen ? 'Hide margin comments rail' : 'Show margin comments rail'}
          >
            <MessageSquareQuote size={13} />
            <span>
              Notes ({marginItemCount})
            </span>
          </button>
        )}

        <button
          type="button"
          className={`pill-btn ${inspectorOpen ? 'pill-btn--active' : ''}`}
          onClick={onToggleInspector}
          title="Inspect prefix tree and exact buildPrompt JSON"
        >
          <GitBranch size={13} />
          <span>Tree Inspector</span>
        </button>

        <button
          type="button"
          className="icon-btn theme-toggle-btn"
          onClick={() => (onCycleTheme ? onCycleTheme() : onUpdateSettings({ theme: nextTheme() }))}
          title={`Theme: ${themeLabel} (click to switch between Auto, Light, and Dark)`}
          aria-label={`Switch theme (current: ${themeLabel})`}
        >
          {settings.theme === 'dark' ? (
            <Moon size={15} />
          ) : settings.theme === 'light' ? (
            <Sun size={15} />
          ) : (
            <Monitor size={15} />
          )}
        </button>
      </div>
    </header>
  );
}
