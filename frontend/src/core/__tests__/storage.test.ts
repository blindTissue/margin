import { describe, expect, it } from 'vitest';
import { createDemoConversationTree, MockPrefixCache } from '../mockEngine';
import {
  DEFAULT_SETTINGS,
  loadSettingsFromStorage,
  parseImportedConversation,
  saveSettingsToStorage,
  serializeConversationTree,
} from '../storage';
import { buildPrompt } from '../tree';

describe('ConversationTree JSON Export & Import Validation', () => {
  it('roundtrips a ConversationTree with side branches and preserves exact buildPrompt output', () => {
    const demo = createDemoConversationTree(new MockPrefixCache());
    const exported = serializeConversationTree(demo);
    const imported = parseImportedConversation(exported);

    expect(imported.id).toBe(demo.id);
    expect(imported.mainLeafId).toBe(demo.mainLeafId);
    expect(buildPrompt(imported, imported.mainLeafId)).toEqual(buildPrompt(demo, demo.mainLeafId));
    expect(Object.keys(imported.sideBranches)).toEqual(Object.keys(demo.sideBranches));
  });

  it('rejects malformed or broken-pointer JSON imports', () => {
    expect(() => parseImportedConversation('{not json')).toThrow(/Invalid JSON/);
    expect(() =>
      parseImportedConversation(JSON.stringify({ id: 'x', rootId: 'r', mainLeafId: 'missing', nodes: {} })),
    ).toThrow(/rootId/);
  });

  it('persists and validates theme preference in AppSettings', () => {
    window.localStorage.clear();
    expect(loadSettingsFromStorage().theme).toBe('system');

    saveSettingsToStorage({ ...DEFAULT_SETTINGS, theme: 'dark', mockMode: true });
    const loaded = loadSettingsFromStorage();
    expect(loaded.theme).toBe('dark');
    expect(loaded.mockMode).toBe(true);
  });
});
