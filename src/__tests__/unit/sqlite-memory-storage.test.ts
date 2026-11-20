import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createMemoryService, type MemoryRecord } from '@zerone-agent/agent-sdk';
import { closeDb } from '../../lib/db';
import { SqliteMemoryStorage } from '../../lib/memory/sqlite-storage';

let dataDir = '';

describe('SqliteMemoryStorage', () => {
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-sdk-memory-'));
    process.env.ZERONE_DATA_DIR = dataDir;
  });

  afterEach(() => {
    closeDb();
    delete process.env.ZERONE_DATA_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('requires open before storage operations', async () => {
    const storage = new SqliteMemoryStorage();
    await assert.rejects(() => storage.getRecord('missing'), /requires open/);
  });

  it('does not let a background commit overwrite a newer revision', async () => {
    const storage = new SqliteMemoryStorage();
    await storage.open();
    const now = '2026-11-20T00:00:00Z';
    const record: MemoryRecord = {
      id: 'revision-race', scope: 'global', workspaceId: null, content: 'User edit',
      importance: 50, status: 'active', revision: 2, createdAt: now, updatedAt: now, deletedAt: null,
    };
    await storage.commit({ insertRecords: [record] });
    await assert.rejects(storage.commit({
      replaceRecords: [{ ...record, content: 'Stale background edit' }],
      appendAudit: [{
        id: 'stale-audit', recordId: record.id, scope: 'global', workspaceId: null,
        operation: 'update', expectedRevision: 1, committedRevision: 2,
        beforeContent: 'Original', afterContent: 'Stale background edit', actor: 'dreaming', committedAt: now,
      }],
    }), /revision/i);
    assert.equal((await storage.getRecord(record.id))?.content, 'User edit');
  });

  it('retains the workspace source when the committed promotion was edited before restart', async () => {
    const storage = new SqliteMemoryStorage();
    const service = createMemoryService({ storage });
    await service.start();
    const workspace = await service.bind({ actor: 'session', workspace: dataDir });
    const { record } = await workspace.add({ scope: 'workspace', content: 'Persistent project fact', importance: 75 });
    assert.ok(record?.workspaceId);
    const source = { workspaceId: record.workspaceId, recordId: record.id, revision: record.revision };
    const promotion = storage.commitPromotion(source, record.content);
    assert.equal(promotion.status, 'committed');
    if (promotion.status !== 'committed') return;
    const global = await service.bind({ actor: 'host' });
    await global.replace(promotion.targetId, 1, { content: 'Different fact after user edit' });
    await service.stop();
    closeDb();
    const reopened = new SqliteMemoryStorage();
    await reopened.open();
    assert.equal(reopened.cleanupPromotion(source).status, 'reassess');
    assert.equal((await reopened.getRecord(record.id))?.status, 'active');
    const approvedAgain = reopened.commitPromotion(source, record.content);
    assert.equal(approvedAgain.status, 'committed');
    assert.notDeepEqual(approvedAgain, promotion);
    assert.equal(reopened.cleanupPromotion(source).status, 'completed');
    assert.equal((await reopened.getRecord(promotion.targetId))?.content, 'Different fact after user edit');
  });

  it('resumes promotion after reopening without creating another target', async () => {
    const storage = new SqliteMemoryStorage();
    const service = createMemoryService({ storage });
    await service.start();
    const workspace = await service.bind({ actor: 'session', workspace: dataDir });
    const { record } = await workspace.add({ scope: 'workspace', content: 'Stable build convention', importance: 75 });
    assert.ok(record?.workspaceId);
    const source = { workspaceId: record.workspaceId, recordId: record.id, revision: record.revision };
    const first = storage.commitPromotion(source, record.content);
    assert.equal(first.status, 'committed');
    await service.stop();
    closeDb();
    const reopened = new SqliteMemoryStorage();
    await reopened.open();
    assert.deepEqual(reopened.commitPromotion(source, record.content), first);
    assert.deepEqual(reopened.resumePromotions(), [{ workDir: fs.realpathSync(dataDir), status: 'completed' }]);
    assert.deepEqual(reopened.resumePromotions(), []);
    assert.equal(reopened.cleanupPromotion(source).status, 'completed');
    assert.equal((await reopened.getRecord(source.recordId))?.status, 'deleted');
    assert.equal((await Array.fromAsync(reopened.scanRecords({ scope: 'global', statuses: ['active'] }))).length, 1);
    await reopened.close();
  });

  it('does not remove a source when identical global content has no receipt', async () => {
    const storage = new SqliteMemoryStorage();
    const service = createMemoryService({ storage });
    await service.start();
    try {
      const workspace = await service.bind({ actor: 'session', workspace: dataDir });
      const global = await service.bind({ actor: 'host' });
      const content = 'Stable deployment constraint';
      const { record } = await workspace.add({ scope: 'workspace', content, importance: 75 });
      assert.ok(record?.workspaceId);
      await global.add({ scope: 'global', content, importance: 75 });
      const source = { workspaceId: record.workspaceId, recordId: record.id, revision: record.revision };
      assert.equal(storage.commitPromotion(source, content).status, 'rejected');
      assert.equal(storage.cleanupPromotion(source).status, 'rejected');
      assert.equal((await storage.getRecord(record.id))?.status, 'active');
    } finally {
      await service.stop();
    }
  });

  it('rejects a normalized duplicate across background writers in the same workspace only', async () => {
    const service = createMemoryService({ storage: new SqliteMemoryStorage() });
    const otherService = createMemoryService({ storage: new SqliteMemoryStorage() });
    await service.start();
    await otherService.start();
    try {
      const summary = await service.bind({ actor: 'summary', workspace: dataDir });
      const dreaming = await otherService.bind({ actor: 'dreaming', workspace: dataDir });
      const other = await service.bind({ actor: 'dreaming', workspace: os.tmpdir() });
      const input = { scope: 'workspace', content: 'Use SQLite for local persistence', importance: 75 } as const;
      const results = await Promise.allSettled([summary.add(input), dreaming.add({ ...input, content: ` ${input.content} ` })]);
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      assert.ok((await other.add(input)).record);
      const existing = (await summary.add({ ...input, content: 'Existing convention' })).record;
      assert.ok(existing);
      const racingContent = 'One active record after update';
      const competing = await Promise.allSettled([
        summary.replace(existing.id, existing.revision, { content: racingContent }),
        dreaming.add({ ...input, content: racingContent }),
      ]);
      assert.equal(competing.filter(({ status }) => status === 'fulfilled').length, 1);
    } finally {
      await service.stop();
      await otherService.stop();
    }
  });

  it('persists a record, replacement, workspace, and atomic audit event', async () => {
    const storage = new SqliteMemoryStorage();
    await storage.open();
    const record: MemoryRecord = {
      id: 'record-1', scope: 'workspace', workspaceId: 'workspace-1', content: 'first',
      importance: 50, status: 'active', revision: 1,
      createdAt: '2026-09-10T00:00:00.000Z', updatedAt: '2026-09-10T00:00:00.000Z', deletedAt: null,
    };
    await storage.commit({
      ensureWorkspaces: [{ id: 'workspace-1', canonicalPath: dataDir }],
      insertRecords: [record],
      appendAudit: [{
        id: 'audit-1', recordId: record.id, scope: record.scope, workspaceId: record.workspaceId,
        operation: 'create', expectedRevision: null, committedRevision: 1,
        beforeContent: null, afterContent: record.content, actor: 'host', committedAt: record.createdAt,
      }],
    });
    assert.deepEqual(await storage.getRecord(record.id), record);
    assert.deepEqual(await Array.fromAsync(storage.scanWorkspaces()), [{ id: 'workspace-1', canonicalPath: dataDir }]);
    assert.equal((await Array.fromAsync(storage.scanAudit({})))[0]?.afterContent, 'first');

    await storage.commit({ replaceRecords: [{ ...record, content: 'second', revision: 2 }] });
    assert.equal((await storage.getRecord(record.id))?.content, 'second');
  });

  it('redacts audit content before purging a record', async () => {
    const storage = new SqliteMemoryStorage();
    await storage.open();
    const record: MemoryRecord = {
      id: 'record-1', scope: 'global', workspaceId: null, content: 'secret', importance: 50,
      status: 'active', revision: 1, createdAt: '2026-09-10T00:00:00.000Z',
      updatedAt: '2026-09-10T00:00:00.000Z', deletedAt: null,
    };
    await storage.commit({ insertRecords: [record], appendAudit: [{
      id: 'audit-1', recordId: record.id, scope: 'global', workspaceId: null, operation: 'create',
      expectedRevision: null, committedRevision: 1, beforeContent: null, afterContent: 'secret',
      actor: 'host', committedAt: record.createdAt,
    }] });
    await storage.commit({ deleteRecords: [record.id], redactAuditForRecords: [record.id] });
    assert.equal(await storage.getRecord(record.id), null);
    assert.equal((await Array.fromAsync(storage.scanAudit({})))[0]?.afterContent, null);
  });

  it('supports SDK service mutations and canonical context rendering end to end', async () => {
    const service = createMemoryService({ storage: new SqliteMemoryStorage() });
    await service.start();
    try {
      const session = await service.bind({ actor: 'session', sessionId: 'session-1', workspace: dataDir });
      const created = await session.add({ scope: 'workspace', content: 'Use the SDK memory service', importance: 75 });
      assert.ok(created.record);
      const record = created.record;
      assert.equal(record.scope, 'workspace');
      assert.match(await session.renderContext(), /<workspace_memory/);
      assert.equal((await session.search({ text: 'SDK memory' }))[0]?.id, record.id);
      assert.equal((await service.admin.queryAudit({ recordId: record.id })).length, 1);
    } finally {
      await service.stop();
    }
  });
});
