import { describe, expect, it } from 'vitest';
import { createDemoConversationTree, MockPrefixCache } from '../mockEngine';
import {
  DEFAULT_SETTINGS,
  INSPECTOR_DEFAULT_WIDTH,
  INSPECTOR_MAX_WIDTH,
  INSPECTOR_MIN_WIDTH,
  clampInspectorWidth,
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

  it('persists and clamps theme preference and inspectorWidth in AppSettings', () => {
    window.localStorage.clear();
    expect(loadSettingsFromStorage().theme).toBe('system');
    expect(loadSettingsFromStorage().inspectorWidth).toBe(INSPECTOR_DEFAULT_WIDTH);

    saveSettingsToStorage({
      ...DEFAULT_SETTINGS,
      theme: 'dark',
      mockMode: true,
      apiKey: 'sk-test-123',
      inspectorWidth: 560,
    });
    const loaded = loadSettingsFromStorage();
    expect(loaded.theme).toBe('dark');
    expect(loaded.mockMode).toBe(true);
    expect(loaded.apiKey).toBe('sk-test-123');
    expect(loaded.inspectorWidth).toBe(560);

    expect(clampInspectorWidth(100, 1440)).toBe(INSPECTOR_MIN_WIDTH);
    expect(clampInspectorWidth(1200, 1440)).toBe(INSPECTOR_MAX_WIDTH);
    expect(clampInspectorWidth(700, 1000)).toBe(600);
  });
});
