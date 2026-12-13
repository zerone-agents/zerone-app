import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clearLegacyWorkspaceStorage,
  parseWorkspaceSnapshot,
  serializeWorkspaceSnapshot,
  workspaceStorageKey,
} from '../../lib/workspace/snapshot';
import type { WorkspaceState } from '../../lib/workspace/types';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value));
  }
}

function withStorage(storage: Storage, run: () => void): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    run();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

const validSnapshot = {
  version: 1,
  open: true,
  tabs: [
    {
      id: 'file',
      kind: 'file',
      title: 'a.ts',
      state: { currentPath: '/repo/a.ts', mode: 'file', revision: null, treeVisible: true },
    },
    { id: 'browser', kind: 'browser', title: 'browser:1', state: {} },
    { id: 'terminal', kind: 'terminal', title: 'terminal:1', state: {} },
  ],
  activeTabId: 'file',
  width: 640,
  fileTreeWidth: 240,
  previewWidth: 400,
};

describe('workspace snapshots', () => {
  it('uses the session-scoped versioned storage key', () => {
    assert.equal(workspaceStorageKey('session-1'), 'zerone:right-workspace:session-1');
  });

  it('parses valid peer Tabs and strips unknown state fields', () => {
    const parsed = parseWorkspaceSnapshot(JSON.stringify({
      ...validSnapshot,
      tabs: [
        { ...validSnapshot.tabs[0], state: { ...validSnapshot.tabs[0].state, draft: 'discard me' } },
        { ...validSnapshot.tabs[1], state: { url: 'https://example.com' } },
        { ...validSnapshot.tabs[2], state: { terminalId: 'dead-id' } },
      ],
    }));
    assert.deepEqual(parsed, validSnapshot);
  });

  it('rejects unknown versions and duplicate IDs', () => {
    assert.equal(parseWorkspaceSnapshot(JSON.stringify({ ...validSnapshot, version: 2 })), undefined);
    assert.equal(parseWorkspaceSnapshot(JSON.stringify({
      ...validSnapshot,
      tabs: [validSnapshot.tabs[0], { ...validSnapshot.tabs[1], id: 'file' }],
    })), undefined);
  });

  it('rejects malformed JSON and invalid workspace fields', () => {
    const invalid: unknown[] = [
      null,
      [],
      { ...validSnapshot, open: 'true' },
      { ...validSnapshot, tabs: {} },
      { ...validSnapshot, activeTabId: 1 },
      { ...validSnapshot, width: '640' },
      { ...validSnapshot, fileTreeWidth: null },
      { ...validSnapshot, previewWidth: 1e400 },
      { ...validSnapshot, tabs: [{ ...validSnapshot.tabs[0], id: '' }] },
      { ...validSnapshot, tabs: [{ ...validSnapshot.tabs[0], title: 1 }] },
      { ...validSnapshot, tabs: [{ ...validSnapshot.tabs[0], kind: 'unknown' }] },
      { ...validSnapshot, tabs: [{ ...validSnapshot.tabs[1], state: null }] },
    ];
    for (const value of invalid) {
      assert.equal(parseWorkspaceSnapshot(JSON.stringify(value)), undefined, JSON.stringify(value));
    }
    for (const raw of [undefined, null, '', '{', '{"version":1,"open":true,"tabs":[],"activeTabId":null,"width":1e400,"fileTreeWidth":240,"previewWidth":400}']) {
      assert.equal(parseWorkspaceSnapshot(raw), undefined);
    }
  });

  it('clamps widths to workspace limits and normalizes the active Tab', () => {
    const parsed = parseWorkspaceSnapshot(JSON.stringify({
      ...validSnapshot,
      activeTabId: null,
      width: -100,
      fileTreeWidth: 99_999,
      previewWidth: 1,
    }));
    assert.ok(parsed);
    assert.equal(parsed.width, 320);
    assert.equal(parsed.fileTreeWidth, 360);
    assert.equal(parsed.previewWidth, 280);
    assert.equal(parsed.activeTabId, 'file');

    const missingActive = parseWorkspaceSnapshot(JSON.stringify({ ...validSnapshot, activeTabId: 'missing' }));
    assert.ok(missingActive);
    assert.equal(missingActive.activeTabId, 'file');

    const empty = parseWorkspaceSnapshot(JSON.stringify({ ...validSnapshot, tabs: [], activeTabId: 'file' }));
    assert.ok(empty);
    assert.equal(empty.activeTabId, null);
  });

  it('accepts width boundaries and clamps values beyond them', () => {
    const boundaries = parseWorkspaceSnapshot(JSON.stringify({
      ...validSnapshot,
      width: 320,
      fileTreeWidth: 200,
      previewWidth: 280,
    }));
    assert.ok(boundaries);
    assert.equal(boundaries.width, 320);
    assert.equal(boundaries.fileTreeWidth, 200);
    assert.equal(boundaries.previewWidth, 280);

    const upperTree = parseWorkspaceSnapshot(JSON.stringify({ ...validSnapshot, fileTreeWidth: 360 }));
    assert.ok(upperTree);
    assert.equal(upperTree.fileTreeWidth, 360);
  });

  it('rejects incomplete or invalid file state', () => {
    const state = validSnapshot.tabs[0].state;
    const invalidStates: unknown[] = [
      null,
      {},
      { ...state, currentPath: 1 },
      { ...state, mode: 'preview' },
      { ...state, revision: false },
      { ...state, treeVisible: 'yes' },
    ];
    for (const fileState of invalidStates) {
      const raw = JSON.stringify({
        ...validSnapshot,
        tabs: [{ ...validSnapshot.tabs[0], state: fileState }],
        activeTabId: 'file',
      });
      assert.equal(parseWorkspaceSnapshot(raw), undefined, raw);
    }
  });

  it('always serializes version 1 without runtime or unknown fields', () => {
    const runtimeState = {
      ...validSnapshot,
      version: 99,
      runtimeOnly: true,
      tabs: [
        { ...validSnapshot.tabs[0], state: { ...validSnapshot.tabs[0].state, dirty: true } },
        { ...validSnapshot.tabs[2], state: { terminalId: 'runtime-terminal' }, runtimeOnly: true },
      ],
      activeTabId: 'terminal',
    } as unknown as WorkspaceState;
    const serialized = JSON.parse(serializeWorkspaceSnapshot(runtimeState));
    assert.deepEqual(serialized, {
      ...validSnapshot,
      tabs: [validSnapshot.tabs[0], validSnapshot.tabs[2]],
      activeTabId: 'terminal',
    });

    const parsed = parseWorkspaceSnapshot(serializeWorkspaceSnapshot(runtimeState));
    assert.ok(parsed);
    assert.deepEqual(parsed.tabs[1].state, {});
  });

  it('clears old preview and file-tree keys once without migrating them', () => {
    const storage = new MemoryStorage();
    const oldKeys = [
      'zerone:file-tree-open',
      'zerone:file-tree-width',
      'zerone:preview-width',
      'zerone:preview-file',
      'zerone:preview-open:one',
      'zerone:preview-file:one',
      'zerone:preview-open:two',
      'zerone:preview-file:two',
    ];
    for (const key of oldKeys) storage.setItem(key, 'old');
    storage.setItem('zerone:unrelated', 'keep');
    storage.setItem('zerone:right-workspace:one', 'keep');

    withStorage(storage, () => {
      clearLegacyWorkspaceStorage();
      for (const key of oldKeys) assert.equal(storage.getItem(key), null, key);
      assert.equal(storage.getItem('zerone:unrelated'), 'keep');
      assert.equal(storage.getItem('zerone:right-workspace:one'), 'keep');
      assert.equal(storage.getItem('zerone:right-workspace:legacy-cleared'), '1');

      storage.setItem('zerone:file-tree-open', 'new-value');
      storage.setItem('zerone:preview-open:three', 'new-value');
      clearLegacyWorkspaceStorage();
      assert.equal(storage.getItem('zerone:file-tree-open'), 'new-value');
      assert.equal(storage.getItem('zerone:preview-open:three'), 'new-value');
    });
  });

  it('ignores unavailable localStorage', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('storage unavailable'); },
    });
    try {
      assert.doesNotThrow(() => clearLegacyWorkspaceStorage());
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });
});
