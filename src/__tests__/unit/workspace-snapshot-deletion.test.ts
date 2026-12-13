import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  removeWorkspaceSnapshot,
  removeWorkspaceSnapshots,
  workspaceStorageKey,
} from '../../lib/workspace/snapshot';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

test('permanent session deletion removes only that session workspace snapshot', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new MemoryStorage();
  storage.setItem(workspaceStorageKey('one'), 'one');
  storage.setItem(workspaceStorageKey('two'), 'two');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    removeWorkspaceSnapshot('one');
    assert.equal(storage.getItem(workspaceStorageKey('one')), null);
    assert.equal(storage.getItem(workspaceStorageKey('two')), 'two');
    removeWorkspaceSnapshots(['two', 'missing']);
    assert.equal(storage.getItem(workspaceStorageKey('two')), null);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('archive deletion invokes snapshot cleanup only after successful API deletion', () => {
  const source = readFileSync('src/components/settings/ArchiveSection.tsx', 'utf8');
  assert.match(source, /if \(response\.ok\) \{\n\s*setSessions\(\(current\) => current\.filter\(\(session\) => session\.id !== sessionId\)\);\n\s*removeWorkspaceSnapshot\(sessionId\);\n\s*evictRightWorkspaceSession\(sessionId\);/);
  assert.match(source, /const deleted = new Set\(results\.filter\(\(result\) => result\.deleted\)\.map\(\(result\) => result\.id\)\);\n\s*removeWorkspaceSnapshots\(deleted\);\n\s*for \(const sessionId of deleted\) evictRightWorkspaceSession\(sessionId\);/);
  assert.match(source, /removeWorkspaceSnapshots\(deletedSessionIds\);\n\s*for \(const sessionId of deletedSessionIds\) evictRightWorkspaceSession\(sessionId\);/);
});

test('bulk deletion response includes the IDs whose snapshots must be removed', () => {
  const source = readFileSync('src/app/api/chat/sessions/bulk-delete/route.ts', 'utf8');
  assert.match(source, /deletedSessionIds/);
});
