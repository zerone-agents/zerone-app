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
