import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation, rebuildRollback, type MessageRecord } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { readSessionExport } from '../../lib/session-store/export';
import { buildSessionExportDocument, formatSessionExport } from '../../lib/session-export';
import { writeAnnotation } from '../../lib/session-store/annotations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { recordSessionError } from '../../lib/session-store/events';
import { acquireRootLease } from '../../lib/session-store/leases';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { registerNativeFixtureSessions } from './native-session-fixture';

function fixture() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  return db;
}

function addSession(db: Database.Database, id: string, sdkId: string = id) {
  db.prepare('INSERT INTO chat_sessions(id, title, sdk_session_id) VALUES (?, ?, ?)')
    .run(id, `Export ${id}`, sdkId);
  if (sdkId) db.prepare('INSERT INTO sdk_session_bindings(session_id, app_session_id, root_session_id) VALUES (?, ?, ?)')
    .run(sdkId, id, sdkId);
  registerNativeFixtureSessions(db);
}

function record(id: string, role: 'user' | 'assistant', content: MessageRecord['message']['content'], minute: number): MessageRecord {
  const timestamp = new Date(Date.UTC(2026, 11, 9, 0, minute)).toISOString();
  return { recordId: id, messageId: `message-${id}`, kind: 'message', actor: { kind: 'main' }, createdAt: timestamp,
    message: { id: `message-${id}`, role, content, timestamp } };
}

function persistentState(db: Database.Database) {
  const tables = ['chat_sessions', 'sdk_sessions', 'sdk_message_records', 'sdk_branch_records',
    'sdk_branch_effective', 'sdk_context_segments', 'sdk_context_refs', 'sdk_root_leases',
    'sdk_operation_journal', 'message_annotations', 'session_runtime_events'];
  return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
}

for (const media of [
  { type: 'image', mimeType: 'image/png', data: 'HIDDEN-MCP-IMAGE-PAYLOAD' },
  { type: 'audio', mimeType: 'audio/wav', data: 'HIDDEN-MCP-AUDIO-PAYLOAD' },
  { type: 'resource', resource: { uri: 'file:///fixture/report.pdf', mimeType: 'application/pdf', blob: 'HIDDEN-MCP-RESOURCE-PAYLOAD' } },
]) {
  test(`hidden MCP calls still omit ${media.type} payloads from visible exported results`, async () => {
    const db = fixture();
    try {
      addSession(db, 'hidden-mcp');
      const store = createTestSessionStore(db);
      // Matches the SDK MCP adapter: text followed by JSON media, without a delimiter.
      const content = 'Visible result text' + JSON.stringify(media);
      await store.commit('hidden-mcp', prepareOperation('hidden-mcp', { kind: 'checkpoint', expectedRevision: null,
        changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [
          record('question', 'user', 'Question', 0),
          record('call', 'assistant', [{ type: 'tool_use', id: 'media-call', name: 'mcp__fixture__media', input: { hidden: 'DO-NOT-EXPORT-INPUT' } }], 1),
          record('result', 'user', [{ type: 'tool_result', tool_use_id: 'media-call', content }], 2),
          record('answer', 'assistant', 'Answer', 3),
        ] } }));
      const visible = await readSessionExport(db, 'hidden-mcp');
      assert.ok(visible);
      for (const format of ['json', 'markdown'] as const) {
        assert.doesNotMatch(formatSessionExport(visible, format, 'en').body, /HIDDEN-MCP-.*-PAYLOAD/);
      }
      writeAnnotation(db, 'hidden-mcp', { sessionId: 'hidden-mcp', branchId: 'main', messageId: 'message-call', recordId: 'call' }, { hidden: true });
      const before = persistentState(db);
      const snapshot = await readSessionExport(db, 'hidden-mcp');
      assert.ok(snapshot);
      assert.deepEqual(snapshot.messages.flatMap(message => message.sources?.map(source => source.recordId) ?? []), ['question', 'result', 'answer']);
      for (const format of ['json', 'markdown'] as const) {
        const body = formatSessionExport(snapshot, format, 'en').body;
        assert.doesNotMatch(body, /HIDDEN-MCP-.*-PAYLOAD|DO-NOT-EXPORT-INPUT|mcp__fixture__media/);
        assert.match(body, /Visible result text/);
        assert.match(body, /embeddedOmitted/);
      }
      assert.deepEqual(persistentState(db), before);
    } finally { db.close(); }
  });
}

test('hidden calls with reused tool IDs classify each result independently and preserve Read output', async () => {
  const db = fixture();
  try {
    addSession(db, 'reused');
    const store = createTestSessionStore(db);
    const media = JSON.stringify({ type: 'image', mimeType: 'image/png', data: 'MCP-PAYLOAD' });
    const ordinary = JSON.stringify({ type: 'image', mimeType: 'image/png', data: 'KEEP-READ-TEXT' });
    await store.commit('reused', prepareOperation('reused', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [
        record('first', 'user', 'First turn', 0),
        record('mcp-call', 'assistant', [{ type: 'tool_use', id: 'reused-id', name: 'mcp__fixture__media', input: {} }], 1),
        record('mcp-result', 'user', [{ type: 'tool_result', tool_use_id: 'reused-id', content: media }], 2),
        record('second', 'user', 'Second turn', 3),
        record('read-call', 'assistant', [{ type: 'tool_use', id: 'reused-id', name: 'Read', input: {} }], 4),
        record('read-result', 'user', [{ type: 'tool_result', tool_use_id: 'reused-id', content: ordinary }], 5),
      ] } }));
    for (const id of ['mcp-call', 'read-call']) writeAnnotation(db, 'reused',
      { sessionId: 'reused', branchId: 'main', messageId: `message-${id}`, recordId: id }, { hidden: true });
    const snapshot = await readSessionExport(db, 'reused');
    assert.ok(snapshot);
    const document = buildSessionExportDocument(snapshot);
    const results = document.messages.flatMap(message => message.content).filter(block => block.type === 'tool_result');
    assert.doesNotMatch(String(results[0].content), /MCP-PAYLOAD/);
    assert.equal(results[1].content, ordinary);
    const markdown = formatSessionExport(snapshot, 'markdown', 'en').body;
    assert.doesNotMatch(markdown, /MCP-PAYLOAD/);
    assert.ok(markdown.includes(ordinary));
  } finally { db.close(); }
});

test('session export includes the complete committed history beyond the API page limit without mutating storage', async () => {
  const db = fixture();
  try {
    addSession(db, 'large');
    const store = createTestSessionStore(db);
    const records = Array.from({ length: 601 }, (_, index) => record(`large-${index}`, index % 2 ? 'assistant' : 'user', `History ${index}`, index));
    await store.commit('large', prepareOperation('large', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: records } }));
    const before = persistentState(db);

    const exported = await readSessionExport(db, 'large');

    assert.ok(exported);
    assert.equal(exported.session.id, 'large');
    assert.equal(exported.session.title, 'Export large');
    assert.equal(exported.session.sdkSessionId, 'large');
    assert.equal(exported.session.branchId, 'main');
    assert.equal(exported.session.revision, 1);
    assert.ok(Number.isFinite(Date.parse(exported.exportedAt)));
    assert.equal(exported.messages.length, 601);
    assert.equal(exported.messages[0].content, 'History 0');
    assert.equal(exported.messages[600].content, 'History 600');
    assert.deepEqual(exported.messages.map(message => message.content), records.map(item => item.message.content));
    assert.deepEqual(persistentState(db), before);
  } finally { db.close(); }
});

test('session export retains pre-compaction originals, tool inputs and outputs while hiding superseded and hidden messages', async () => {
  const db = fixture();
  try {
    addSession(db, 'compact');
    const store = createTestSessionStore(db);
    const userText = '<!--files:[{"name":"notes.txt","type":"text/plain","size":12,"filePath":"/fixture/notes.txt"}]-->Read these notes.';
    const records = [
      record('original-user', 'user', userText, 0),
      record('tool-call', 'assistant', [{ type: 'thinking', thinking: 'Consider the notes.' },
        { type: 'tool_use', id: 'read-call', name: 'Read', input: { file_path: '/fixture/notes.txt' } }], 1),
      record('tool-result', 'user', [{ type: 'tool_result', tool_use_id: 'read-call', content: 'Original tool output.' }], 2),
      record('old-answer', 'assistant', 'Superseded answer.', 3),
      record('hidden-user', 'user', 'Do not export hidden content.', 4),
    ];
    await store.commit('compact', prepareOperation('compact', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: records } }));
    const revised = { ...record('new-answer', 'assistant', 'Revised answer.', 5), messageId: 'message-old-answer' };
    revised.message.id = 'message-old-answer';
    await store.commit('compact', prepareOperation('compact', { kind: 'revise', expectedRevision: 1,
      changeSet: { kind: 'revise', branchId: 'main', messageId: 'message-old-answer', newRecord: revised,
        contextUpdate: { segments: [{ kind: 'records', recordIds: ['original-user', 'tool-call', 'tool-result', 'new-answer', 'hidden-user'] }] } } }));
    writeAnnotation(db, 'compact', { sessionId: 'compact', branchId: 'main', messageId: 'message-hidden-user', recordId: 'hidden-user' }, { hidden: true });
    const state = await store.loadSession('compact');
    assert.ok(state);
    const summary = { summaryRecordId: 'summary', covers: { branchId: 'main', recordIds: state.branches[0].effective } };
    await store.commit('compact', prepareOperation('compact', { kind: 'compact', expectedRevision: state.revision,
      changeSet: { kind: 'compact', branchId: 'main', newRecords: [{ ...record('summary', 'user', 'A compact summary.', 6), kind: 'summary' }],
        summary, context: { segments: [{ kind: 'summary', ...summary }] } } }));
    recordSessionError(db, 'compact', 'failed-attempt', 'A visible runtime failure.');
    assert.deepEqual((await store.loadContext('compact', 'main')).map(message => message.content), ['A compact summary.']);
    const before = persistentState(db);

    const exported = await readSessionExport(db, 'compact');

    assert.ok(exported);
    assert.deepEqual(exported.messages.flatMap(message => message.sources?.map(source => source.recordId) ?? []),
      ['original-user', 'tool-call', 'tool-result', 'new-answer', 'summary']);
    assert.equal(exported.messages[0].content, userText);
    assert.equal(exported.messages[0].blocks, undefined);
    const assistant = exported.messages.find(message => message.sources?.some(source => source.recordId === 'tool-call'));
    assert.deepEqual(assistant?.blocks, [
      { type: 'reasoning', reasoning: 'Consider the notes.' },
      { type: 'tool_use', id: 'read-call', name: 'Read', input: { file_path: '/fixture/notes.txt' } },
      { type: 'tool_result', tool_use_id: 'read-call', content: 'Original tool output.' },
      { type: 'text', text: 'Revised answer.' },
    ]);
    assert.ok(exported.messages.some(message => message.blocks?.some(block => typeof block === 'object' && block !== null &&
      'type' in block && block.type === 'compact' && 'summary' in block && block.summary === 'A compact summary.')));
    assert.ok(exported.messages.some(message => message.role === 'error' && message.content === 'A visible runtime failure.'));
    const display = await readAppHistory(db, 'compact', { limit: 500 });
    assert.deepEqual(exported.messages.map(message => {
      const projected = { ...message };
      delete projected.blocks;
      delete projected.mcpToolResultIndices;
      return projected;
    }), display?.messages);
    assert.deepEqual(persistentState(db), before);
  } finally { db.close(); }
});

test('session export uses only the current main branch, excluding rolled-back, child and unrelated session content', async () => {
  const db = fixture();
  try {
    addSession(db, 'parent', 'root');
    addSession(db, 'other', 'other-sdk');
    const store = createTestSessionStore(db);
    const records = [
      record('first-user', 'user', 'Keep first prompt.', 0),
      record('first-answer', 'assistant', 'Keep first answer.', 1),
      record('undone-user', 'user', 'Exclude undone prompt.', 2),
      record('undone-answer', 'assistant', 'Exclude undone answer.', 3),
    ];
    await store.commit('root', prepareOperation('root', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: records } }));
    await store.commit('child', prepareOperation('child', { kind: 'register',
      ownership: { rootSessionId: 'root', parentSessionId: 'root', parentToolUseId: 'task-child' } }));
    await store.commit('child', prepareOperation('child', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [record('child-only', 'assistant', 'Do not leak the child transcript.', 1)] } }));
    await store.commit('other-sdk', prepareOperation('other-sdk', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [record('other-only', 'user', 'Do not leak another session.', 1)] } }));
    const state = await store.loadSession('root');
    assert.ok(state);
    const plan = rebuildRollback('root', state.branches[0], new Map(records.map(item => [item.recordId, item])), 'message-first-answer');
    await store.commit('root', prepareOperation('root', { kind: 'rollback', expectedRevision: state.revision,
      changeSet: { kind: 'rollback', fromBranchId: 'main', atMessageId: 'message-first-answer', newBranchId: 'kept',
        records: plan.logs, effective: plan.effective, context: plan.context } }));
    assert.equal((await store.loadHistory('root', 'main')).records.length, 4, 'rolled-back history remains stored');
    acquireRootLease(db, 'root', 'active-generation', 300_000, Date.now);
    const before = persistentState(db);

    const exported = await readSessionExport(db, 'parent');

    assert.ok(exported);
    assert.equal(exported.session.sdkSessionId, 'root');
    assert.equal(exported.session.branchId, 'kept');
    assert.deepEqual(exported.messages.map(message => message.content), ['Keep first prompt.', 'Keep first answer.']);
    assert.deepEqual(persistentState(db), before, 'export cannot acquire, release or renew the active generation lease');
  } finally { db.close(); }
});

test('empty and missing sessions export without creating SDK histories or write leases', async () => {
  const db = fixture();
  try {
    addSession(db, 'empty', '');
    const before = persistentState(db);

    const empty = await readSessionExport(db, 'empty');

    assert.ok(empty);
    assert.equal(empty.session.id, 'empty');
    assert.equal(empty.session.sdkSessionId, null);
    assert.equal(empty.session.branchId, null);
    assert.equal(empty.session.revision, null);
    assert.deepEqual(empty.messages, []);
    assert.equal(await readSessionExport(db, 'missing'), null);
    assert.deepEqual(persistentState(db), before);
  } finally { db.close(); }
});

test('export distinguishes JSON-looking user text from structured image and text blocks', async () => {
  const db = fixture();
  try {
    addSession(db, 'attachment');
    const store = createTestSessionStore(db);
    const literal = '[{"type":"text","text":"This is user-authored JSON, not a content block."}]';
    const imageBlocks: MessageRecord['message']['content'] = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'fixture-image-data' } },
      { type: 'text', text: 'Describe this image.' },
    ];
    await store.commit('attachment', prepareOperation('attachment', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [record('literal', 'user', literal, 0),
        record('image', 'user', imageBlocks, 1)] } }));
    const before = persistentState(db);

    const exported = await readSessionExport(db, 'attachment');

    assert.ok(exported);
    assert.equal(exported.messages[0].content, literal);
    assert.equal(exported.messages[0].blocks, undefined);
    assert.deepEqual(exported.messages[1].blocks, imageBlocks);
    assert.deepEqual(persistentState(db), before);
  } finally { db.close(); }
});
