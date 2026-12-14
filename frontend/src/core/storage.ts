import { getPathToNode } from './tree';
import type { ConversationTree, TreeNode } from './types';

export const CONVERSATIONS_STORAGE_KEY = 'margin_chat_conversations_v1';
export const SETTINGS_STORAGE_KEY = 'margin_chat_settings_v1';

export type ThemePreference = 'system' | 'light' | 'dark';

export const INSPECTOR_MIN_WIDTH = 260;
export const INSPECTOR_MAX_WIDTH = 760;
export const INSPECTOR_DEFAULT_WIDTH = 420;

export function clampInspectorWidth(width: number, viewportWidth?: number): number {
  const maxByViewport =
    viewportWidth && viewportWidth > 0 ? Math.floor(viewportWidth * 0.6) : INSPECTOR_MAX_WIDTH;
  const effectiveMax = Math.max(INSPECTOR_MIN_WIDTH, Math.min(INSPECTOR_MAX_WIDTH, maxByViewport));
  if (!Number.isFinite(width)) return INSPECTOR_DEFAULT_WIDTH;
  return Math.round(Math.max(INSPECTOR_MIN_WIDTH, Math.min(effectiveMax, width)));
}

export const IS_DEMO_BUILD =
  typeof import.meta !== 'undefined' &&
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_DEMO_MODE ===
    'true';

export interface AppSettings {
  upstreamBaseUrl: string;
  modelOverride: string;
  apiKey: string;
  mockMode: boolean;
  theme: ThemePreference;
  inspectorWidth: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  upstreamBaseUrl: 'http://localhost:30000/v1',
  modelOverride: '',
  apiKey: '',
  mockMode: IS_DEMO_BUILD,
  theme: 'system',
  inspectorWidth: INSPECTOR_DEFAULT_WIDTH,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates an unknown JSON payload as a well-formed ConversationTree.
 * Ensures rootId, mainLeafId, nodes, and parent pointers are intact and acyclic.
 */
export function validateConversationTree(raw: unknown): ConversationTree {
  if (!isRecord(raw)) {
    throw new Error('Imported JSON must be a conversation object');
  }
  if (typeof raw.id !== 'string' || !raw.id) {
    throw new Error('Conversation is missing a valid string "id"');
  }
  if (typeof raw.rootId !== 'string' || !raw.rootId) {
    throw new Error('Conversation is missing a valid "rootId"');
  }
  if (typeof raw.mainLeafId !== 'string' || !raw.mainLeafId) {
    throw new Error('Conversation is missing a valid "mainLeafId"');
  }
  if (!isRecord(raw.nodes)) {
    throw new Error('Conversation is missing "nodes" map');
  }

  const nodes: Record<string, TreeNode> = {};
  for (const [nodeId, nodeVal] of Object.entries(raw.nodes)) {
    if (!isRecord(nodeVal)) {
      throw new Error(`Invalid node entry for "${nodeId}"`);
    }
    if (nodeVal.id !== nodeId) {
      throw new Error(`Node key "${nodeId}" does not match node.id`);
    }
    if (nodeVal.role !== 'system' && nodeVal.role !== 'user' && nodeVal.role !== 'assistant') {
      throw new Error(`Node "${nodeId}" has invalid role`);
    }
    if (typeof nodeVal.content !== 'string') {
      throw new Error(`Node "${nodeId}" is missing string content`);
    }
    const status =
      nodeVal.status === 'streaming'
        ? 'stopped'
        : nodeVal.status === 'final' || nodeVal.status === 'stopped' || nodeVal.status === 'error'
          ? nodeVal.status
          : 'final';

    const rawNode = nodeVal as unknown as TreeNode;
    if (Array.isArray(rawNode.images)) {
      for (const img of rawNode.images) {
        Object.freeze(img);
      }
      Object.freeze(rawNode.images);
    }
    if (Array.isArray(rawNode.webActivity)) {
      for (const ev of rawNode.webActivity) {
        if (Array.isArray(ev.results)) {
          for (const src of ev.results) {
            Object.freeze(src);
          }
          Object.freeze(ev.results);
        }
        Object.freeze(ev);
      }
      Object.freeze(rawNode.webActivity);
    }

    nodes[nodeId] = Object.freeze({
      ...rawNode,
      status,
    });
  }

  const root = nodes[raw.rootId];
  if (!root || root.parentId !== null) {
    throw new Error('Conversation rootId is missing or has non-null parentId');
  }
  if (!nodes[raw.mainLeafId]) {
    throw new Error('Conversation mainLeafId does not exist in nodes');
  }

  const tree: ConversationTree = {
    id: raw.id,
    title: typeof raw.title === 'string' && raw.title ? raw.title : 'Imported Conversation',
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
    rootId: raw.rootId,
    mainLeafId: raw.mainLeafId,
    nodes,
    sideBranches: isRecord(raw.sideBranches)
      ? (raw.sideBranches as ConversationTree['sideBranches'])
      : {},
    lastLeafByChild: isRecord(raw.lastLeafByChild)
      ? (raw.lastLeafByChild as ConversationTree['lastLeafByChild'])
      : {},
  };

  // Validate acyclic path from mainLeafId to rootId and all side branches
  getPathToNode(tree, tree.mainLeafId);
  for (const branch of Object.values(tree.sideBranches)) {
    if (!tree.nodes[branch.anchorNodeId] || !tree.nodes[branch.leafId]) {
      throw new Error(`Side branch "${branch.id}" references missing node(s)`);
    }
    getPathToNode(tree, branch.leafId);
  }

  return tree;
}

export function serializeConversationTree(tree: ConversationTree): string {
  return JSON.stringify(tree, null, 2);
}

export function parseImportedConversation(jsonText: string): ConversationTree {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid JSON: ${(err as Error).message}`);
  }
  return validateConversationTree(parsed);
}

export function loadConversationsFromStorage(): ConversationTree[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(CONVERSATIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: ConversationTree[] = [];
    for (const item of parsed) {
      try {
        valid.push(validateConversationTree(item));
      } catch {
        // Skip corrupt entries without losing remaining history
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveConversationsToStorage(conversations: ConversationTree[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(CONVERSATIONS_STORAGE_KEY, JSON.stringify(conversations));
  } catch {
    // If large base64 images exceed localStorage quota, retry without images on older inactive chats
    try {
      const trimmed = conversations.map((conv, idx) => {
        if (idx === 0) return conv;
        const nodes: Record<string, TreeNode> = {};
        for (const [id, node] of Object.entries(conv.nodes)) {
          if (node.images && node.images.length > 0) {
            const { images: _dropped, ...rest } = node;
            nodes[id] = rest;
          } else {
            nodes[id] = node;
          }
        }
        return { ...conv, nodes };
      });
      window.localStorage.setItem(CONVERSATIONS_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore quota errors cleanly
    }
  }
}

export function loadSettingsFromStorage(): AppSettings {
  if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) return DEFAULT_SETTINGS;
    const theme: ThemePreference =
      parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
        ? parsed.theme
        : DEFAULT_SETTINGS.theme;
    const inspectorWidth =
      typeof parsed.inspectorWidth === 'number'
        ? clampInspectorWidth(parsed.inspectorWidth)
        : DEFAULT_SETTINGS.inspectorWidth;
    return {
      upstreamBaseUrl:
        typeof parsed.upstreamBaseUrl === 'string' && parsed.upstreamBaseUrl.trim()
          ? parsed.upstreamBaseUrl
          : DEFAULT_SETTINGS.upstreamBaseUrl,
      modelOverride: typeof parsed.modelOverride === 'string' ? parsed.modelOverride : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      mockMode: typeof parsed.mockMode === 'boolean' ? parsed.mockMode : DEFAULT_SETTINGS.mockMode,
      theme,
      inspectorWidth,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettingsToStorage(settings: AppSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
}
