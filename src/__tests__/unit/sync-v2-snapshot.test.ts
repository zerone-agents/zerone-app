import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { withSyncChanges } from '../../lib/sync/v2/changes';
import { freezeSnapshot, materializeSnapshot } from '../../lib/sync/v2/snapshot';
import { writeAnnotation } from '../../lib/session-store/annotations';
import { MAX_REQUEST_BYTES, type TargetKey } from '../../lib/sync/v2/protocol';

const target: TargetKey = { serverIdentity: 'hub', origin: 'https://hub.example', tenantId: 't', userId: 'u' };
function setup(db: Database.Database, origin: 'native' | 'pending' = 'native') {
  initDb(db);
  withSyncChanges(db, changes => {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','main')");
    db.exec("INSERT INTO sdk_session_bindings VALUES ('main','app','main')");
    changes.create('app', origin);
  });
  db.prepare('INSERT INTO cloud_sync_targets(target_key,server_identity,origin,tenant_id,user_id,enabled) VALUES (?,?,?,?,?,1)')
    .run('target', target.serverIdentity, target.origin, target.tenantId, target.userId);
  db.exec("INSERT INTO cloud_sync_bindings(target_key,app_session_id) VALUES ('target','app')");
}

test('frozen SDK history and annotations survive revision, GC and database reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-snapshot-'));
  const path = join(dir, 'db.sqlite');
  let db = new Database(path);
  try {
    setup(db);
    const store = createTestSessionStore(db);
    await store.commit('main', prepareOperation('main', { kind: 'checkpoint', expectedRevision: null, changeSet: {
      kind: 'checkpoint', branchId: 'b', newRecords: [{ recordId: 'r', message: { id: 'm', role: 'user', content: 'original-body' }, actor: { kind: 'main' } }],
    } }));
    const snapshot = freezeSnapshot(db, target, 'app')!;
    assert.ok(snapshot);
    const original = materializeSnapshot(db, snapshot.snapshotId);
    assert.equal(original.payload?.messages[0].content, 'original-body');
    assert.equal(freezeSnapshot(db, target, 'app')?.snapshotId, snapshot.snapshotId);
    const secondConnection = new Database(path);
    try { assert.equal(freezeSnapshot(secondConnection, target, 'app')?.snapshotId, snapshot.snapshotId); }
    finally { secondConnection.close(); }
    assert.equal((db.prepare('SELECT COUNT(*) FROM cloud_sync_outbox_records').pluck().get()), 1);
    const frozen = db.prepare('SELECT frozen_json FROM cloud_sync_outbox').pluck().get() as string;
    assert.equal(frozen.includes('original-body'), false, 'outbox must not copy message bodies');
    withSyncChanges(db, changes => {
      db.exec("UPDATE chat_sessions SET title='Later title' WHERE id='app'");
      changes.touch('app');
    });
    assert.equal(materializeSnapshot(db, snapshot.snapshotId).payload?.session.title, 'New Chat');
    // Later display changes must not be read during a retry.
    writeAnnotation(db, 'app', { sessionId: 'main', branchId: 'b', messageId: 'm', recordId: 'r' }, { hidden: true, feedback: 'negative' });
    assert.equal(materializeSnapshot(db, snapshot.snapshotId).payload?.messages.length, 1);
    const hidden = freezeSnapshot(db, target, 'app')!;
    assert.deepEqual(materializeSnapshot(db, hidden.snapshotId).payload?.messages, []);
    await store.commit('main', prepareOperation('main', { kind: 'revise', expectedRevision: 1, changeSet: {
      kind: 'revise', branchId: 'b', messageId: 'm', newRecord: { recordId: 'r2', message: { id: 'm', role: 'user', content: 'revised-body' }, actor: { kind: 'main' } },
      contextUpdate: { segments: [{ kind: 'records', recordIds: ['r2'] }] },
    } }));
    const revised = freezeSnapshot(db, target, 'app')!;
    assert.equal(materializeSnapshot(db, revised.snapshotId).payload?.messages[0].content, 'revised-body');
    assert.deepEqual(materializeSnapshot(db, snapshot.snapshotId), original);
    await store.deleteSession('main', prepareOperation('main', { kind: 'delete', cascadeOwned: true }));
    assert.ok(db.prepare("SELECT 1 FROM sdk_message_records WHERE record_id='r'").get());
    db.close();
    db = new Database(path);
    assert.deepEqual(materializeSnapshot(db, snapshot.snapshotId), original);
    withSyncChanges(db, changes => { db.exec("DELETE FROM chat_sessions WHERE id='app'"); changes.remove('app'); });
    assert.throws(() => materializeSnapshot(db, snapshot.snapshotId), /materializable/);
    assert.equal(db.prepare('SELECT COUNT(*) FROM sdk_message_records').pluck().get(), 0);
    const deleted = freezeSnapshot(db, target, 'app')!;
    assert.equal(deleted.kind, 'delete');
    assert.equal(materializeSnapshot(db, deleted.snapshotId).payload, null);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('oversize snapshots remain complete and blocked; unsupported or changed projections fail closed', async () => {
  const db = new Database(':memory:');
  try {
    setup(db);
    const content = 'x'.repeat(MAX_REQUEST_BYTES);
    await createTestSessionStore(db).commit('main', prepareOperation('main', { kind: 'checkpoint', expectedRevision: null, changeSet: {
      kind: 'checkpoint', branchId: 'b', newRecords: [{ recordId: 'r', message: { id: 'm', role: 'user', content }, actor: { kind: 'main' } }],
    } }));
    const frozen = freezeSnapshot(db, target, 'app')!;
    assert.equal(frozen.state, 'blocked');
    assert.equal(materializeSnapshot(db, frozen.snapshotId).payload?.messages[0].content.length, content.length);
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_ack').pluck().get(), 0);
    db.exec('UPDATE cloud_sync_outbox SET projection_version=99');
    assert.throws(() => materializeSnapshot(db, frozen.snapshotId), /projection/);
    db.exec("UPDATE cloud_sync_outbox SET projection_version=1, frozen_json=json_set(frozen_json,'$.session.title','tampered')");
    assert.throws(() => materializeSnapshot(db, frozen.snapshotId), /digest mismatch/);
  } finally { db.close(); }
});

test('pending histories never freeze; native empty histories do; disabled targets never authorize', () => {
  const db = new Database(':memory:');
  try {
    setup(db, 'pending');
    assert.equal(freezeSnapshot(db, target, 'app'), null);
    db.exec("UPDATE cloud_sync_sessions SET origin='native'");
    const empty = freezeSnapshot(db, target, 'app')!;
    assert.deepEqual(materializeSnapshot(db, empty.snapshotId).payload?.messages, []);
    db.exec('UPDATE cloud_sync_targets SET enabled=0');
    assert.equal(freezeSnapshot(db, target, 'app'), null);
    assert.equal(freezeSnapshot(db, { ...target, userId: 'other' }, 'app'), null);
  } finally { db.close(); }
});

test('full cloud history preserves tool grouping, summary events and ordinal rather than model context', async () => {
  const db = new Database(':memory:');
  try {
    setup(db);
    const store = createTestSessionStore(db);
    await store.commit('main', prepareOperation('main', { kind: 'checkpoint', expectedRevision: null, changeSet: {
      kind: 'checkpoint', branchId: 'b', newRecords: [
        { recordId: 'u', message: { id: 'u', role: 'user', content: 'question' }, actor: { kind: 'main' } },
        { recordId: 'a', message: { id: 'a', role: 'assistant', content: [{ type: 'tool_use', id: 'tool', name: 'Read', input: {} }] }, actor: { kind: 'main' } },
        { recordId: 't', message: { id: 't', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'result' }] }, actor: { kind: 'main' } },
        { recordId: 'z', message: { id: 'z', role: 'assistant', content: 'answer' }, actor: { kind: 'main' } },
      ],
    } }));
    await store.commit('main', prepareOperation('main', { kind: 'compact', expectedRevision: 1, changeSet: {
      kind: 'compact', branchId: 'b', newRecords: [
        { recordId: 's', kind: 'summary', message: { id: 's', role: 'user', content: 'summary-body' }, actor: { kind: 'main' } },
        { recordId: 'ack', kind: 'summary', message: { id: 'ack', role: 'assistant', content: 'synthetic-ack' }, actor: { kind: 'main' } },
      ],
      summary: { summaryRecordId: 's', covers: { branchId: 'b', recordIds: ['u', 'a', 't', 'z'] } },
      context: { segments: [{ kind: 'summary', summaryRecordId: 's', covers: { branchId: 'b', recordIds: ['u', 'a', 't', 'z'] } }] },
    } }));
    const frozen = freezeSnapshot(db, target, 'app')!;
    const messages = materializeSnapshot(db, frozen.snapshotId).payload!.messages;
    assert.equal(messages.length, 3);
    assert.deepEqual(messages.map(message => message.ordinal), [0, 1, 2]);
    assert.equal(messages[0].content, 'question', 'compacted original remains in full history');
    assert.match(messages[1].id, /^group:/);
    const blocks = JSON.parse(messages[1].content) as { type: string; toolUseId?: string }[];
    assert.equal(blocks.find(block => block.type === 'tool_result')?.toolUseId, 'tool');
    assert.match(messages[2].content, /summary-body/);
    assert.equal(JSON.stringify(messages).includes('synthetic-ack'), false);
    db.exec('DELETE FROM sdk_summary_records');
    assert.deepEqual(materializeSnapshot(db, frozen.snapshotId).payload!.messages, messages, 'retry uses frozen summary markers');
  } finally { db.close(); }
});

test('automatic compact grouping is frozen without changing older outbox projections', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  setup(db);
  const store = createTestSessionStore(db);
  await store.commit('main', prepareOperation('main', { kind: 'checkpoint', expectedRevision: null, changeSet: {
    kind: 'checkpoint', branchId: 'b', newRecords: [
      { recordId: 'u', actor: { kind: 'main' }, message: { id: 'u', role: 'user', content: 'question', timestamp: '2026-12-08T00:00:00Z' } },
      { recordId: 'a', actor: { kind: 'main' }, message: { id: 'a', role: 'assistant', content: 'Working', timestamp: '2026-12-08T00:00:01Z' } },
    ],
  } }));
  const summary = { summaryRecordId: 's', covers: { branchId: 'b', recordIds: ['u', 'a'] } };
  await store.commit('main', prepareOperation('main', { kind: 'compact', expectedRevision: 1, changeSet: {
    kind: 'compact', branchId: 'b', newRecords: [
      { recordId: 's', kind: 'summary', actor: { kind: 'sdk' }, message: { id: 's', role: 'user', content: 'summary', timestamp: '2026-12-08T00:00:02Z' } },
    ], summary, context: { segments: [{ kind: 'summary', ...summary }] },
  } }));
  await store.commit('main', prepareOperation('main', { kind: 'checkpoint', expectedRevision: 2, changeSet: {
    kind: 'checkpoint', branchId: 'b', newRecords: [
      { recordId: 'z', actor: { kind: 'main' }, message: { id: 'z', role: 'assistant', content: 'Final', timestamp: '2026-12-08T00:00:03Z' } },
    ],
  } }));
  const preCompactUsage = { inputTokens: 180_000, totalInputTokens: 180_000, outputTokens: 100, cacheReadTokens: 0, cacheCreationTokens: 0 };
  writeAnnotation(db, 'app', { sessionId: 'main', branchId: 'b', recordId: 'a', messageId: 'a' }, { tokenUsage: preCompactUsage });
  const oldSnapshot = freezeSnapshot(db, target, 'app')!;
  const oldEnvelope = materializeSnapshot(db, oldSnapshot.snapshotId);
  assert.equal(oldEnvelope.payload!.messages.length, 4, 'unknown compaction keeps the legacy standalone grouping');
  // A version-1 snapshot written before this display metadata existed.
  db.exec("UPDATE cloud_sync_outbox SET frozen_json=json_remove(frozen_json,'$.records[0].inlineCompact','$.records[1].inlineCompact','$.records[2].inlineCompact','$.records[3].inlineCompact')");
  for (const [ordinal, id] of ['u', 'a', 's', 'z'].entries()) {
    db.prepare('INSERT INTO sdk_generation_records VALUES (?,?,?,?,?,?)').run('app', 'auto', ordinal, 'main', 'b', id);
  }
  withSyncChanges(db, changes => changes.touch('app'));
  const snapshot = freezeSnapshot(db, target, 'app')!;
  const envelope = materializeSnapshot(db, snapshot.snapshotId);
  assert.equal(envelope.payload!.messages.length, 2, 'automatic compact stays inside the single assistant work group');
  assert.equal(envelope.payload!.messages[1].token_usage, JSON.stringify(preCompactUsage),
    'the frozen version-1 projection keeps its existing wire contract; current UI invalidation must not rewrite it');
  assert.match(envelope.payload!.messages[1].content, /summary/);
  assert.match(envelope.payload!.messages[1].content, /Final/);
  db.exec('DELETE FROM sdk_generation_records');
  assert.deepEqual(materializeSnapshot(db, snapshot.snapshotId), envelope, 'retry uses frozen grouping, not current provenance');
  assert.deepEqual(materializeSnapshot(db, oldSnapshot.snapshotId), oldEnvelope, 'old projection bytes and digest remain valid');
});
