import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryConflictError, MemoryStore, workspaceIdForPath } from '../../lib/memory/store';
import { closeDb } from '../../lib/db';

let tempDir = '';

describe('MemoryStore', () => {
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-memory-store-'));
    process.env.ZERONE_DATA_DIR = tempDir;
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
    delete process.env.ZERONE_DATA_DIR;
  });

  it('creates records and audit events atomically', () => {
    const store = new MemoryStore();
    const record = store.create({ scope: 'global', content: '使用 TypeScript' }, { actor: 'session', sessionId: 'session-1' });
    assert.equal(store.get(record.id)?.revision, 1);
    assert.equal(store.listAudit()[0]?.afterContent, '使用 TypeScript');
    assert.equal(store.listAudit()[0]?.scope, 'global');
    assert.equal(store.listAudit()[0]?.sessionId, 'session-1');
  });

  it('rejects stale revisions without changing the record', () => {
    const store = new MemoryStore();
    const record = store.create({ scope: 'global', content: 'old' }, { actor: 'ui' });
    store.update(record.id, 1, { content: 'new' }, { actor: 'ui' });
    assert.throws(() => store.update(record.id, 1, { content: 'stale' }, { actor: 'ui' }), MemoryConflictError);
    assert.equal(store.get(record.id)?.content, 'new');
  });

  it('keeps workspace identities collision-resistant and non-reversible', () => {
    assert.notEqual(workspaceIdForPath('/a/b_c'), workspaceIdForPath('/a_b/c'));
  });

  it('does not automatically inject archived records', () => {
    const store = new MemoryStore();
    const record = store.create({ scope: 'global', content: 'archived fact' }, { actor: 'ui' });
    store.update(record.id, record.revision, { status: 'archived' }, { actor: 'dreaming' });
    assert.ok(!store.renderSnapshot().includes('archived fact'));
  });

  it('archives lower-importance records before exceeding a scope budget', () => {
    const store = new MemoryStore();
    const first = store.create({ scope: 'user', content: 'a'.repeat(900), importance: 1 }, { actor: 'ui' });
    store.create({ scope: 'user', content: 'b'.repeat(900), importance: 90 }, { actor: 'ui' });
    assert.equal(store.get(first.id)?.status, 'archived');
  });

  it('explicitly searches both active and archived records', () => {
    const store = new MemoryStore();
    const record = store.create({ scope: 'global', content: 'SQLite 是唯一权威存储' }, { actor: 'ui' });
    store.update(record.id, record.revision, { status: 'archived' }, { actor: 'ui' });
    assert.equal(store.search('SQLite', ['global'])[0]?.id, record.id);
  });
});
