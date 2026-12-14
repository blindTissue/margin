import { useRef, useState } from 'react';
import { Download, MessageSquarePlus, Trash2, Upload } from 'lucide-react';
import { serializeConversationTree } from '../core/storage';
import type { ConversationTree } from '../core/types';

interface SidebarProps {
  open: boolean;
  conversations: ConversationTree[];
  activeId: string;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onDelete: (id: string) => void;
  onImportJson: (jsonText: string) => void;
}

export function Sidebar({
  open,
  conversations,
  activeId,
  onSelect,
  onNewChat,
  onDelete,
  onImportJson,
}: SidebarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  if (!open) return null;

  const activeConv = conversations.find((c) => c.id === activeId);

  const handleExport = () => {
    if (!activeConv) return;
    const json = serializeConversationTree(activeConv);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = activeConv.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'conversation';
    link.href = url;
    link.download = `margin-chat-${safeName}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setImportError(null);
      const text = await file.text();
      onImportJson(text);
    } catch (err) {
      setImportError((err as Error).message);
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  return (
    <aside className="sidebar" aria-label="Conversations">
      <div className="sidebar-actions">
        <button type="button" className="btn-primary btn-full" onClick={onNewChat}>
          <MessageSquarePlus size={15} />
          <span>New Chat</span>
        </button>
      </div>

      <div className="sidebar-list">
        {conversations.map((conv) => {
          const isActive = conv.id === activeId;
          const branchCount = Object.keys(conv.sideBranches).length;
          const turnCount = Object.values(conv.nodes).filter((n) => n.role === 'assistant').length;
          return (
            <div
              key={conv.id}
              className={`sidebar-item ${isActive ? 'sidebar-item--active' : ''}`}
              onClick={() => onSelect(conv.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(conv.id);
                }
              }}
            >
              <div className="sidebar-item-body">
                <div className="sidebar-item-title">{conv.title}</div>
                <div className="sidebar-item-meta">
                  {turnCount} {turnCount === 1 ? 'reply' : 'replies'}
                  {branchCount > 0 ? ` · ${branchCount} ${branchCount === 1 ? 'note' : 'notes'}` : ''}
                </div>
              </div>
              <button
                type="button"
                className="icon-btn icon-btn--sm sidebar-delete-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(conv.id);
                }}
                title="Delete conversation"
                aria-label={`Delete ${conv.title}`}
              >
                <Trash2 size={13} />
              </button>
            </div>
          );
        })}
      </div>

      <div className="sidebar-footer">
        {importError && <div className="sidebar-error">{importError}</div>}
        <div className="sidebar-io-row">
          <button
            type="button"
            className="pill-btn"
            onClick={handleExport}
            disabled={!activeConv}
            title="Download full ConversationTree as JSON"
          >
            <Download size={13} />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            className="pill-btn"
            onClick={() => fileInputRef.current?.click()}
            title="Import an exported ConversationTree JSON file"
          >
            <Upload size={13} />
            <span>Import JSON</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => void handleFileChange(e)}
          />
        </div>
      </div>
    </aside>
  );
}
