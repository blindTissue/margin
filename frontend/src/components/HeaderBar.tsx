import { useState } from 'react';
import {
  FlaskConical,
  GitBranch,
  MessageSquareQuote,
  PanelLeft,
  RefreshCw,
  Settings,
  Sparkles,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { AppSettings } from '../core/storage';
import type { SglangConnectionState } from '../hooks/useSglangConnection';

interface HeaderBarProps {
  title: string;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  marginItemCount: number;
  marginRailOpen: boolean;
  onToggleMarginRail: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  connection: SglangConnectionState;
  onLoadDemoThread: () => void;
}

export function HeaderBar({
  title,
  sidebarOpen,
  onToggleSidebar,
  marginItemCount,
  marginRailOpen,
  onToggleMarginRail,
  inspectorOpen,
  onToggleInspector,
  settings,
  onUpdateSettings,
  connection,
  onLoadDemoThread,
}: HeaderBarProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);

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
        <h1 className="header-title" title={title}>
          {title}
        </h1>
      </div>

      <div className="header-right">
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
      </div>
    </header>
  );
}
