import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ToolContext } from '@zerone-agent/agent-sdk';
import { MemoryConflictError, MemoryStore, workspaceIdForPath } from '../../lib/memory/store';
import { MEMORY_AUDIT_EVENT_LIMIT } from '../../lib/memory/format';
import { FileMemoryProvider } from '../../lib/memory/file-provider';
import { createMemorySearchTool } from '../../lib/memory/memory-search-tool';
import { createMemoryTool, MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS } from '../../lib/memory/memory-tool';
import { closeDb, createSession } from '../../lib/db';

let tempDir = '';

function createToolContext(agentId: string): ToolContext {
  return {
    cwd: tempDir,
    agentId,
    subprocessEnv: {},
    services: {
      askUser: null,
      findTool: { deferredTools: [], activatedTools: new Set() },
      config: new Map(),
      cron: null,
    },
  };
}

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

  it('creates Memory tool records with the requested importance', async () => {
    const tool = createMemoryTool(new FileMemoryProvider());
    const result = await tool.call(
      { action: 'add', target: 'memory', content: '优先保留这条记忆', importance: 'high' },
      createToolContext('test-agent'),
    );
    const record = new MemoryStore().list('global')[0];
    assert.equal(record?.importance, 75);
    assert.equal(result.content, `Memory record added. id=${record?.id} revision=1 scope=global`);
  });

  it('requires an importance level for Memory additions', async () => {
    const tool = createMemoryTool(new FileMemoryProvider());
    const result = await tool.call(
      { action: 'add', target: 'memory', content: '缺少重要度' },
      createToolContext('test-agent'),
    );

    assert.equal(result.is_error, true);
    assert.equal(result.content, 'add requires importance.');
  });

  it('rejects oversized additions before writing a record', async () => {
    const tool = createMemoryTool(new FileMemoryProvider());
    const content = `${'a'.repeat(MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS - 1)}中`;
    const result = await tool.call(
      { action: 'add', target: 'memory', content, importance: 'high' },
      createToolContext('test-agent'),
    );

    assert.equal(result.is_error, true);
    assert.match(String(result.content), /501 weighted characters, exceeding the limit of 500/);
    assert.match(String(result.content), /genuine reuse value/);
    assert.match(String(result.content), /skip this memory operation/);
    assert.deepEqual(new MemoryStore().list('global'), []);
  });

  it('validates additions after applying persistence whitespace normalization', async () => {
    const tool = createMemoryTool(new FileMemoryProvider());
    const content = `${'a'.repeat(MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS)}\n`;
    const result = await tool.call(
      { action: 'add', target: 'memory', content, importance: 'medium' },
      createToolContext('test-agent'),
    );

    assert.equal(result.is_error, false);
    assert.equal(new MemoryStore().list('global')[0]?.content, 'a'.repeat(MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS));
  });

  it('rejects oversized replacements without changing the existing record', async () => {
    const store = new MemoryStore();
    const record = store.create({ scope: 'global', content: 'keep this' }, { actor: 'ui' });
    const tool = createMemoryTool(new FileMemoryProvider());
    const result = await tool.call(
      {
        action: 'replace',
        record_id: record.id,
        expected_revision: record.revision,
        new_text: '中'.repeat((MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS / 2) + 1),
        importance: 'medium',
      },
      createToolContext('test-agent'),
    );

    assert.equal(result.is_error, true);
    assert.match(String(result.content), /502 weighted characters, exceeding the limit of 500/);
    assert.equal(store.get(record.id)?.content, 'keep this');
    assert.equal(store.get(record.id)?.revision, 1);
  });

  it('validates replacements after applying persistence whitespace normalization', async () => {
    const store = new MemoryStore();
    const record = store.create({ scope: 'global', content: 'old' }, { actor: 'ui' });
    const tool = createMemoryTool(new FileMemoryProvider());
    const replacement = `${'b'.repeat(MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS)}\n`;
    const result = await tool.call(
      {
        action: 'replace',
        record_id: record.id,
        expected_revision: record.revision,
        new_text: replacement,
        importance: 'medium',
      },
      createToolContext('test-agent'),
    );

    assert.equal(result.is_error, false);
    assert.equal(store.get(record.id)?.content, 'b'.repeat(MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS));
  });

  it('returns a structured tool error when workspace memory is unavailable', async () => {
    const tool = createMemoryTool(new FileMemoryProvider());
    const result = await tool.call(
      { action: 'add', target: 'workspace', content: '不应写入任何工作区', importance: 'low' },
      createToolContext('test-agent'),
    );
    assert.equal(result.content, 'The current session has no associated workspace directory, so workspace memory is unavailable.');
    assert.equal(result.is_error, true);
    assert.deepEqual(new MemoryStore().listWorkspaces(), []);
  });

  it('directs the model to MemorySearch when a record id is not found', async () => {
    const tool = createMemoryTool(new FileMemoryProvider());
    const result = await tool.call(
      { action: 'remove', record_id: 'missing-record', expected_revision: 1 },
      createToolContext('test-agent'),
    );

    assert.equal(result.is_error, true);
    assert.equal(result.content, 'Memory record not found. Use MemorySearch to find the current record.');
  });

  it('returns the current record metadata after replace and the id after remove', async () => {
    const tool = createMemoryTool(new FileMemoryProvider());
    const added = await tool.call(
      { action: 'add', target: 'user', content: 'original', importance: 'medium' },
      createToolContext('test-agent'),
    );
    const record = new MemoryStore().list('user')[0]!;
    assert.equal(added.content, `Memory record added. id=${record.id} revision=1 scope=user`);

    const replaced = await tool.call(
      { action: 'replace', record_id: record.id, expected_revision: 1, new_text: 'updated', importance: 'high' },
      createToolContext('test-agent'),
    );
    assert.equal(replaced.content, `Memory record updated. id=${record.id} revision=2 scope=user`);

    const removed = await tool.call(
      { action: 'remove', record_id: record.id, expected_revision: 2 },
      createToolContext('test-agent'),
    );
    assert.equal(removed.content, `Memory record removed. id=${record.id}`);
  });

  it('routes Dreaming workspace additions to the explicitly selected workspace', async () => {
    const store = new MemoryStore();
    const firstPath = path.join(tempDir, 'workspace-a');
    const secondPath = path.join(tempDir, 'workspace-b');
    const firstId = store.ensureWorkspace(firstPath);
    const secondId = store.ensureWorkspace(secondPath);
    const tool = createMemoryTool(new FileMemoryProvider(), { allowExplicitWorkspace: true });

    const result = await tool.call(
      {
        action: 'add',
        target: 'workspace',
        working_directory: secondPath,
        content: '仅属于 workspace-b',
        importance: 'high',
      },
      createToolContext('dreaming-agent'),
    );

    assert.equal(result.is_error, false);
    assert.equal(store.list('workspace', firstId).length, 0);
    assert.equal(store.list('workspace', secondId)[0]?.content, '仅属于 workspace-b');
    assert.equal(store.list('workspace', secondId)[0]?.importance, 75);
    assert.equal(store.listAudit()[0]?.workspacePath, secondPath);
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

  it('finds workspace memory using natural-language terms containing a hyphen', async () => {
    const provider = new FileMemoryProvider();
    provider.setWorkspaceDir(path.join(tempDir, 'agent-hub'));
    const memoryTool = createMemoryTool(provider);
    const searchTool = createMemorySearchTool(provider);
    const content = 'zerone-agents monorepo 集合的本地绝对路径：agent-hub';

    await memoryTool.call(
      { action: 'add', target: 'workspace', content, importance: 'medium' },
      createToolContext('test-agent'),
    );

    const result = await searchTool.call(
      { query: 'zerone-agents monorepo 集合的本地绝对路径', limit: 5 },
      createToolContext('test-agent'),
    );

    assert.equal(typeof result.content, 'string');
    if (typeof result.content !== 'string') return;
    assert.match(result.content, /scope=workspace/);
    assert.match(result.content, new RegExp(content));
  });
});
