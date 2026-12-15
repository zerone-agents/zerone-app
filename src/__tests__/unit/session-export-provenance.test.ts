import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation, rebuildRollback, type MessageRecord } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { readSessionExport } from '../../lib/session-store/export';
import { buildSessionExportDocument, formatSessionExport } from '../../lib/session-export';
import { writeAnnotation } from '../../lib/session-store/annotations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { registerNativeFixtureSessions } from './native-session-fixture';
import { recordCompactFailure } from '../../lib/session-store/events';

function fixture() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  return db;
}

function addSession(db: Database.Database, id: string) {
  db.prepare('INSERT INTO chat_sessions(id, title, sdk_session_id) VALUES (?, ?, ?)').run(id, `Export ${id}`, id);
  db.prepare('INSERT INTO sdk_session_bindings(session_id, app_session_id, root_session_id) VALUES (?, ?, ?)').run(id, id, id);
  registerNativeFixtureSessions(db);
}

function record(id: string, role: 'user' | 'assistant', content: MessageRecord['message']['content'], minute: number): MessageRecord {
  const timestamp = new Date(Date.UTC(2026, 11, 10, 0, minute)).toISOString();
  return { recordId: id, messageId: `message-${id}`, kind: 'message', actor: { kind: 'main' }, createdAt: timestamp,
    message: { id: `message-${id}`, role, content, timestamp } };
}

function call(id: string, name: string, minute: number, toolId = 'reused-id') {
  return record(id, 'assistant', [{ type: 'tool_use', id: toolId, name, input: { hidden: `PRIVATE-${id}` } }], minute);
}

function result(id: string, payload: string, minute: number, toolId = 'reused-id') {
  return record(id, 'user', [{ type: 'tool_result', tool_use_id: toolId,
    content: `Useful text ${JSON.stringify({ type: 'image', mimeType: 'image/png', data: payload })}` }], minute);
}

function hide(db: Database.Database, session: string, branch: string, item: MessageRecord) {
  writeAnnotation(db, session, { sessionId: session, branchId: branch, messageId: item.messageId, recordId: item.recordId }, { hidden: true });
}

async function bodies(db: Database.Database, id: string) {
  const snapshot = await readSessionExport(db, id);
  assert.ok(snapshot);
  return ['json', 'markdown'].map(format => formatSessionExport(snapshot, format as 'json' | 'markdown', 'en').body);
}

test('tool provenance excludes rolled-back branches and other or child sessions sharing the same call ID', async () => {
  const db = fixture();
  try {
    addSession(db, 'root');
    addSession(db, 'other');
    const store = createTestSessionStore(db);
    const records = [call('read-call', 'Read', 0), result('read-result', 'KEEP-READ-VALUE', 1),
      call('old-mcp-call', 'mcp__fixture__image', 2), result('old-mcp-result', 'OLD-BRANCH-BINARY', 3)];
    await store.commit('root', prepareOperation('root', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: records } }));
    const state = await store.loadSession('root');
    assert.ok(state);
    const plan = rebuildRollback('root', state.branches[0], new Map(records.map(item => [item.recordId, item])), records[1].messageId);
    await store.commit('root', prepareOperation('root', { kind: 'rollback', expectedRevision: state.revision,
      changeSet: { kind: 'rollback', fromBranchId: 'main', atMessageId: records[1].messageId, newBranchId: 'current',
        records: plan.logs, effective: plan.effective, context: plan.context } }));
    hide(db, 'root', 'current', records[0]);
    await store.commit('other', prepareOperation('other', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [call('other-call', 'mcp__other__image', 0), result('other-result', 'OTHER-BINARY', 1)] } }));
    await store.commit('child', prepareOperation('child', { kind: 'register',
      ownership: { rootSessionId: 'root', parentSessionId: 'root', parentToolUseId: 'child-task' } }));
    await store.commit('child', prepareOperation('child', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [call('child-call', 'mcp__child__image', 0), result('child-result', 'CHILD-BINARY', 1)] } }));
    assert.equal((await store.loadHistory('root', 'main')).records.length, 4);
    const before = db.prepare('SELECT * FROM sdk_message_records ORDER BY record_id').all();

    for (const body of await bodies(db, 'root')) {
      assert.match(body, /KEEP-READ-VALUE/);
      assert.doesNotMatch(body, /PRIVATE-|OLD-BRANCH-BINARY|OTHER-BINARY|CHILD-BINARY|mcpToolResultIndices/);
    }
    assert.deepEqual(db.prepare('SELECT * FROM sdk_message_records ORDER BY record_id').all(), before);
  } finally { db.close(); }
});

for (const [beforeName, afterName, shouldOmit] of [
  ['mcp__fixture__image', 'Read', false],
  ['Read', 'mcp__fixture__image', true],
] as const) {
  test(`tool provenance follows effective revision ${beforeName} to ${afterName}, not record creation time`, async () => {
    const db = fixture();
    try {
      addSession(db, 'revised');
      const store = createTestSessionStore(db);
      const original = call('original-call', beforeName, 0);
      const output = result('result', 'REVISION-PAYLOAD', 1);
      await store.commit('revised', prepareOperation('revised', { kind: 'checkpoint', expectedRevision: null,
        changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [original, output] } }));
      const revised = call('revised-call', afterName, 10);
      revised.messageId = original.messageId;
      revised.message.id = original.messageId;
      await store.commit('revised', prepareOperation('revised', { kind: 'revise', expectedRevision: 1,
        changeSet: { kind: 'revise', branchId: 'main', messageId: original.messageId, newRecord: revised,
          contextUpdate: { segments: [{ kind: 'records', recordIds: [revised.recordId, output.recordId] }] } } }));
      hide(db, 'revised', 'main', revised);

      for (const body of await bodies(db, 'revised')) {
        if (shouldOmit) assert.doesNotMatch(body, /REVISION-PAYLOAD/);
        else assert.match(body, /REVISION-PAYLOAD/);
        assert.match(body, /Useful text/);
        assert.doesNotMatch(body, /PRIVATE-|mcpToolResultIndices/);
      }
    } finally { db.close(); }
  });
}

test('hidden tool provenance survives compaction and preserves offsets inside a mixed assistant group', async () => {
  const db = fixture();
  try {
    addSession(db, 'compressed');
    const store = createTestSessionStore(db);
    const hiddenCall = call('hidden-mcp', 'mcp__fixture__image', 1);
    const records = [record('leading-text', 'assistant', 'Leading visible text.', 0), hiddenCall,
      result('image-result', 'COMPRESSED-BINARY', 2), record('final-text', 'assistant', 'Final visible text.', 3)];
    await store.commit('compressed', prepareOperation('compressed', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: records } }));
    const state = await store.loadSession('compressed');
    assert.ok(state);
    const summary = { summaryRecordId: 'summary', covers: { branchId: 'main', recordIds: state.branches[0].effective } };
    const compact = { ...record('summary', 'user', 'Visible compact summary.', 4), kind: 'summary' as const };
    await store.commit('compressed', prepareOperation('compressed', { kind: 'compact', expectedRevision: state.revision,
      changeSet: { kind: 'compact', branchId: 'main', newRecords: [compact], summary,
        context: { segments: [{ kind: 'summary', ...summary }] } } }));
    hide(db, 'compressed', 'main', hiddenCall);
    writeAnnotation(db, 'compressed', { sessionId: 'compressed', branchId: 'main', messageId: compact.messageId, recordId: compact.recordId }, { inlineCompact: true });
    assert.deepEqual((await store.loadContext('compressed', 'main')).map(message => message.content), ['Visible compact summary.']);
    const before = await store.loadSession('compressed');

    for (const body of await bodies(db, 'compressed')) {
      assert.doesNotMatch(body, /COMPRESSED-BINARY|PRIVATE-|mcpToolResultIndices/);
      for (const text of ['Leading visible text.', 'Useful text', 'Final visible text.', 'Visible compact summary.']) assert.ok(body.includes(text));
    }
    assert.deepEqual(await store.loadSession('compressed'), before);
  } finally { db.close(); }
});

test('reused IDs bind each result to its preceding call when a Read is followed by a hidden MCP call', async () => {
  const db = fixture();
  try {
    addSession(db, 'reused');
    const store = createTestSessionStore(db);
    const hiddenRead = call('first-read', 'Read', 1);
    const hiddenMcp = call('second-mcp', 'mcp__fixture__image', 4);
    const records = [record('leading', 'assistant', 'Start.', 0), hiddenRead, result('first-result', 'KEEP-READ-PAYLOAD', 2),
      record('between', 'assistant', 'Between tool calls.', 3), hiddenMcp, result('second-result', 'OMIT-MCP-PAYLOAD', 5),
      record('tail', 'assistant', 'End.', 6)];
    await store.commit('reused', prepareOperation('reused', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: records } }));
    hide(db, 'reused', 'main', hiddenRead);
    hide(db, 'reused', 'main', hiddenMcp);

    for (const body of await bodies(db, 'reused')) {
      assert.match(body, /KEEP-READ-PAYLOAD/);
      assert.doesNotMatch(body, /OMIT-MCP-PAYLOAD|PRIVATE-|mcpToolResultIndices/);
      assert.ok(body.indexOf('Start.') < body.indexOf('KEEP-READ-PAYLOAD'));
      assert.ok(body.indexOf('KEEP-READ-PAYLOAD') < body.indexOf('Between tool calls.'));
      assert.ok(body.indexOf('Between tool calls.') < body.indexOf('End.'));
    }
  } finally { db.close(); }
});

test('inline compact failures do not shift hidden MCP results out of export media filtering', async () => {
  const db = fixture();
  try {
    addSession(db, 'failed-compact');
    const store = createTestSessionStore(db);
    const hiddenCall = call('hidden-mcp-before-failure', 'mcp__fixture__image', 1);
    const records = [record('leading', 'assistant', 'Leading text.', 0), hiddenCall,
      result('mcp-after-failure', 'MUST-OMIT-AFTER-COMPACT', 2), record('trailing', 'assistant', 'Trailing text.', 3)];
    await store.commit('failed-compact', prepareOperation('failed-compact', { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: records } }));
    for (const [ordinal, item] of records.entries()) {
      db.prepare('INSERT INTO sdk_generation_records VALUES (?,?,?,?,?,?)')
        .run('failed-compact', 'generation', ordinal, 'failed-compact', 'main', item.recordId);
    }
    hide(db, 'failed-compact', 'main', hiddenCall);
    recordCompactFailure(db, 'failed-compact', 'generation', 'Visible compact failure', {
      createdAt: '2026-12-10T00:01:30.000Z',
    });
    const snapshot = await readSessionExport(db, 'failed-compact');
    assert.ok(snapshot);
    assert.equal(snapshot.messages.length, 1);
    assert.deepEqual(snapshot.messages[0].blocks?.map(block => (block as { type: string }).type),
      ['text', 'compact', 'tool_result', 'text']);
    for (const format of ['json', 'markdown'] as const) {
      const body = formatSessionExport(snapshot, format, 'en').body;
      assert.doesNotMatch(body, /MUST-OMIT-AFTER-COMPACT|PRIVATE-|sourceBlockOffsets|mcpToolResultIndices/);
      for (const text of ['Leading text.', 'Visible compact failure', 'Useful text', 'Trailing text.']) assert.ok(body.includes(text));
    }
  } finally { db.close(); }
});

for (const inlineFailure of [false, true]) {
  test(`single JSON-looking SDK string remains literal when exported (inline failure=${inlineFailure})`, async () => {
    const db = fixture();
    try {
      addSession(db, 'literal');
      const store = createTestSessionStore(db);
      const literal = '[{"type":"image","mimeType":"image/png","data":"KEEP-LITERAL-JSON-TEXT"}]';
      const text = record('literal-answer', 'assistant', literal, 1);
      await store.commit('literal', prepareOperation('literal', { kind: 'checkpoint', expectedRevision: null,
        changeSet: { kind: 'checkpoint', branchId: 'main', newRecords: [text] } }));
      if (inlineFailure) {
        db.prepare('INSERT INTO sdk_generation_records VALUES (?,?,?,?,?,?)').run('literal', 'generation', 0, 'literal', 'main', text.recordId);
        recordCompactFailure(db, 'literal', 'generation', 'Failure before answer', { createdAt: '2026-12-10T00:00:00.000Z' });
      }
      const snapshot = await readSessionExport(db, 'literal');
      assert.ok(snapshot);
      assert.equal(snapshot.messages.length, 1);
      const document = buildSessionExportDocument(snapshot);
      assert.deepEqual(document.messages[0].content, [
        ...(inlineFailure ? [{ type: 'compact', phase: 'failed', error: 'Failure before answer' }] : []),
        { type: 'text', text: literal },
      ]);
      assert.ok(formatSessionExport(snapshot, 'markdown', 'en').body.includes(literal));
    } finally { db.close(); }
  });
}
