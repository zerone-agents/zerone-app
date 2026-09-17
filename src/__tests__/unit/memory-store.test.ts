import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryConflictError, MemoryStore, workspaceIdForPath } from '../../lib/memory/store';
import { MEMORY_AUDIT_EVENT_LIMIT } from '../../lib/memory/format';
import { FileMemoryProvider } from '../../lib/memory/file-provider';
import { closeDb, createSession } from '../../lib/db';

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

  it('keeps only the most recent audit events', () => {
    const store = new MemoryStore();
    for (let index = 0; index <= MEMORY_AUDIT_EVENT_LIMIT; index += 1) {
      store.create({ scope: 'global', content: `audit-${index}` }, { actor: 'ui' });
    }
    const events = store.listAudit(MEMORY_AUDIT_EVENT_LIMIT + 1);
    assert.equal(events.length, MEMORY_AUDIT_EVENT_LIMIT);
    assert.ok(events.every((event) => event.afterContent !== 'audit-0'));
  });

  it('detects audit events created after a cursor', () => {
    const store = new MemoryStore();
    const cursor = store.getAuditCursor();
    assert.equal(store.hasAuditAfter(cursor), false);
    store.create({ scope: 'global', content: 'new footprint' }, { actor: 'ui' });
    assert.equal(store.hasAuditAfter(cursor), true);
    assert.equal(store.hasAuditAfter(store.getAuditCursor()), false);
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

  it('lists known workspaces by their canonical paths for structured selection', () => {
    const store = new MemoryStore();
    store.ensureWorkspace(path.join(tempDir, 'project-b'));
    store.ensureWorkspace(path.join(tempDir, 'project-a'));
    assert.deepEqual(store.listWorkspaces().map((workspace) => workspace.canonicalPath), [
      path.join(tempDir, 'project-a'),
      path.join(tempDir, 'project-b'),
    ]);
  });

  it('registers workspace directories already associated with chat sessions', () => {
    const workDir = path.join(tempDir, 'chat-project');
    createSession('Project chat', undefined, undefined, workDir);
    assert.deepEqual(new MemoryStore().listWorkspaces().map((workspace) => workspace.canonicalPath), [workDir]);
  });

  it('does not offer filesystem roots as workspace memory scopes', () => {
    createSession('Root session', undefined, undefined, path.parse(tempDir).root);
    assert.deepEqual(new MemoryStore().listWorkspaces(), []);
    assert.throws(() => new MemoryStore().ensureWorkspace(path.parse(tempDir).root), /Filesystem roots/);
  });

  it('does not automatically inject archived records', () => {
    const store = new MemoryStore();
    const record = store.create({ scope: 'global', content: 'archived fact' }, { actor: 'ui' });
    store.update(record.id, record.revision, { status: 'archived' }, { actor: 'dreaming' });
    assert.ok(!store.renderSnapshot().includes('archived fact'));
  });

  it('renders an agent snapshot with scoped prompt tags and without record metadata', () => {
    const store = new MemoryStore();
    store.create({ scope: 'global', content: 'Use TypeScript' }, { actor: 'ui' });

    const snapshot = store.renderSnapshot();

    assert.match(snapshot, /^<global_memory>/m);
    assert.match(snapshot, /<\/global_memory>/);
    assert.match(snapshot, /<user_profile>/);
    assert.match(snapshot, /<\/user_profile>/);
    assert.match(snapshot, /<\/global_memory>\n<user_profile>/);
    assert.match(snapshot, /Use TypeScript \(Importance: Medium\)/);
    assert.match(snapshot, /\[Updated: \d{4}-\d{2}-\d{2}\]/);
    assert.doesNotMatch(snapshot, /id=/);
    assert.doesNotMatch(snapshot, /revision=/);
    assert.doesNotMatch(snapshot, /<memories>/);
  });

  it('renders workspace memory with a single newline between XML sections', () => {
    const store = new MemoryStore();
    const workspaceId = store.ensureWorkspace(path.join(tempDir, 'workspace'));
    store.create({ scope: 'workspace', workspaceId, content: 'Use pnpm' }, { actor: 'ui', workspaceId });

    const snapshot = store.renderSnapshot(workspaceId);

    assert.match(snapshot, /<\/user_profile>\n<workspace_memory>/);
    assert.match(snapshot, /Use pnpm \(Importance: Medium\)/);
    assert.match(snapshot, /<\/workspace_memory>$/);
  });

  it('archives lower-importance records before exceeding a scope budget', () => {
    const store = new MemoryStore();
    const first = store.create({ scope: 'user', content: 'a'.repeat(900), importance: 25 }, { actor: 'ui' });
    store.create({ scope: 'user', content: 'b'.repeat(900), importance: 100 }, { actor: 'ui' });
    assert.equal(store.get(first.id)?.status, 'archived');
  });

  it('uses weighted characters when enforcing a workspace scope budget', () => {
    const store = new MemoryStore();
    const workspaceId = store.ensureWorkspace(path.join(tempDir, 'weighted-capacity'));
    const older = store.create({ scope: 'workspace', workspaceId, content: '中'.repeat(3000), importance: 25 }, { actor: 'ui' });
    const newer = store.create({ scope: 'workspace', workspaceId, content: '文'.repeat(2500), importance: 75 }, { actor: 'ui' });

    assert.equal(store.get(older.id)?.status, 'archived');
    assert.equal(store.get(newer.id)?.status, 'active');
  });

  it('explicitly searches both active and archived records', () => {
    const store = new MemoryStore();
    const record = store.create({ scope: 'global', content: 'SQLite 是唯一权威存储' }, { actor: 'ui' });
    store.update(record.id, record.revision, { status: 'archived' }, { actor: 'ui' });
    assert.equal(store.search('SQLite', ['global'])[0]?.id, record.id);
  });

  it('finds spaced natural-language terms containing a hyphen', () => {
    const store = new MemoryStore();
    const record = store.create({
      scope: 'global',
      content: '实例 ec2-china 的旧配置已经清理。',
    }, { actor: 'ui' });

    assert.equal(store.search('EC2 服务器 ec2-china', ['global'])[0]?.id, record.id);
  });

});
