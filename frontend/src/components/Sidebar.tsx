import { useRef, useState } from 'react';
import { Download, FileText, MessageSquarePlus, Pencil, Search, Trash2, Upload, X } from 'lucide-react';
import { serializeConversationTree } from '../core/storage';
import { exportConversationToMarkdown } from '../core/tree';
import type { ConversationTree } from '../core/types';

interface SidebarProps {
  open: boolean;
  conversations: ConversationTree[];
  activeId: string;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onDelete: (id: string) => void;
  onRename?: (id: string, title: string) => void;
  onImportJson: (jsonText: string) => void;
}

export function Sidebar({
  open,
  conversations,
  activeId,
  onSelect,
  onNewChat,
  onDelete,
  onRename,
  onImportJson,
}: SidebarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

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

  const handleExportMarkdown = () => {
    if (!activeConv) return;
    const md = exportConversationToMarkdown(activeConv);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = activeConv.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'conversation';
    link.href = url;
    link.download = `margin-chat-${safeName}.md`;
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

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const filteredConversations = trimmedQuery
    ? conversations.filter((conv) => {
        if (conv.title.toLowerCase().includes(trimmedQuery)) return true;
        return Object.values(conv.nodes).some(
          (n) => n.kind !== 'system' && n.content.toLowerCase().includes(trimmedQuery),
        );
      })
    : conversations;

  const commitRename = (id: string) => {
    const clean = editingTitle.trim();
    if (clean) {
      onRename?.(id, clean);
    }
    setEditingId(null);
    setEditingTitle('');
  };

  return (
    <aside className="sidebar" aria-label="Conversations">
      <div className="sidebar-actions">
        <button type="button" className="btn-primary btn-full" onClick={onNewChat}>
          <MessageSquarePlus size={15} />
          <span>New Chat</span>
        </button>
        {conversations.length > 1 && (
          <div className="sidebar-search">
            <Search size={13} className="sidebar-search-icon" />
            <input
              type="text"
              className="sidebar-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chats…"
              aria-label="Search conversations"
            />
            {searchQuery && (
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                <X size={11} />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="sidebar-list">
        {filteredConversations.length === 0 ? (
          <div className="sidebar-empty-search">No matching conversations</div>
        ) : (
          filteredConversations.map((conv) => {
            const isActive = conv.id === activeId;
            const branchCount = Object.keys(conv.sideBranches).length;
            const turnCount = Object.values(conv.nodes).filter((n) => n.role === 'assistant').length;
            const isRenaming = editingId === conv.id;
            return (
              <div
                key={conv.id}
                className={`sidebar-item ${isActive ? 'sidebar-item--active' : ''}`}
                onClick={() => {
                  if (!isRenaming) onSelect(conv.id);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (!isRenaming && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onSelect(conv.id);
                  }
                }}
              >
                <div className="sidebar-item-body">
                  {isRenaming ? (
                    <input
                      type="text"
                      className="sidebar-rename-input"
                      value={editingTitle}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onBlur={() => commitRename(conv.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename(conv.id);
                        } else if (e.key === 'Escape') {
                          setEditingId(null);
                        }
                      }}
                      aria-label="Rename conversation input"
                    />
                  ) : (
                    <div className="sidebar-item-title">{conv.title}</div>
                  )}
                  <div className="sidebar-item-meta">
                    {turnCount} {turnCount === 1 ? 'reply' : 'replies'}
                    {branchCount > 0 ? ` · ${branchCount} ${branchCount === 1 ? 'note' : 'notes'}` : ''}
                  </div>
                </div>
                <div className="sidebar-item-actions">
                  {onRename && !isRenaming && (
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm sidebar-delete-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingId(conv.id);
                        setEditingTitle(conv.title);
                      }}
                      title="Rename conversation"
                      aria-label={`Rename ${conv.title}`}
                    >
                      <Pencil size={12} />
                    </button>
                  )}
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
              </div>
            );
          })
        )}
      </div>

      <div className="sidebar-footer">
        {importError && <div className="sidebar-error">{importError}</div>}
        <div className="sidebar-io-row">
          <button
            type="button"
            className="pill-btn"
            onClick={handleExportMarkdown}
            disabled={!activeConv}
            title="Download readable Markdown document (main thread + margin notes + sources)"
          >
            <FileText size={13} />
            <span>Export MD</span>
          </button>
          <button
            type="button"
            className="pill-btn"
            onClick={handleExport}
            disabled={!activeConv}
            title="Download full ConversationTree as JSON"
          >
            <Download size={13} />
            <span>JSON</span>
          </button>
          <button
            type="button"
            className="pill-btn"
            onClick={() => fileInputRef.current?.click()}
            title="Import an exported ConversationTree JSON file"
          >
            <Upload size={13} />
            <span>Import</span>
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
