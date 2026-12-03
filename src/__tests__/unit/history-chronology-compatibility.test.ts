import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { foldEffectiveHistory } from '../../lib/session-store/history';
import { indexHistoryPage } from '../../lib/session-store/history-page-index';
import { readBranchSnapshot } from '../../lib/session-store/sqlite-store';
import { withSyncChanges } from '../../lib/sync/v2/changes';
import { freezeSnapshot, materializeSnapshot } from '../../lib/sync/v2/snapshot';
import { canonicalize, digestEnvelope, type Envelope, type TargetKey } from '../../lib/sync/v2/protocol';

const target: TargetKey = { serverIdentity: 'hub', origin: 'https://hub.example', tenantId: 't', userId: 'u' };
const at = (second: number) => `2026-12-03T00:00:${String(second).padStart(2, '0')}.000Z`;

function setup(db: Database.Database) {
  initDb(db);
  withSyncChanges(db, changes => {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','main')");
    db.exec("INSERT INTO sdk_session_bindings VALUES ('main','app','main')");
    changes.create('app', 'native');
  });
  db.prepare('INSERT INTO cloud_sync_targets(target_key,server_identity,origin,tenant_id,user_id,enabled) VALUES (?,?,?,?,?,1)')
    .run('target', target.serverIdentity, target.origin, target.tenantId, target.userId);
  db.exec("INSERT INTO cloud_sync_bindings(target_key,app_session_id) VALUES ('target','app')");
}

test('legacy v1 outbox replays its frozen order and timestamps despite SDK event chronology', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'history-order-outbox-'));
  const filename = join(folder, 'db.sqlite');
  let db = new Database(filename);
  try {
    setup(db);
    const store = createTestSessionStore(db);
    await store.commit('main', prepareOperation('main', { kind: 'checkpoint', expectedRevision: null, changeSet: {
      kind: 'checkpoint', branchId: 'b', newRecords: [
        { recordId: 'u', message: { id: 'u', role: 'user', content: 'question', timestamp: at(0) }, actor: { kind: 'main' } },
        { recordId: 'a', message: { id: 'a', role: 'assistant', content: 'final answer', timestamp: at(3) }, actor: { kind: 'main' } },
      ],
    } }));
    await store.commit('main', prepareOperation('main', { kind: 'compact', expectedRevision: 1, changeSet: {
      kind: 'compact', branchId: 'b', newRecords: [
        { recordId: 's', kind: 'summary', message: { id: 's', role: 'user', content: 'summary', timestamp: at(1) }, actor: { kind: 'main' } },
      ],
      summary: { summaryRecordId: 's', covers: { branchId: 'b', recordIds: ['u'] } },
      context: { segments: [
        { kind: 'summary', summaryRecordId: 's', covers: { branchId: 'b', recordIds: ['u'] } },
        { kind: 'records', recordIds: ['a'] },
      ] },
    } }));
    const snapshot = freezeSnapshot(db, target, 'app'); assert.ok(snapshot);
    const current = materializeSnapshot(db, snapshot.snapshotId); assert.ok(current.payload);

    // Model an outbox frozen before event-time ordering existed. Its retry must
    // retain the already certified old wire, including the summary at the end.
    const oldOrder = ['u', 'a', 's'];
    const frozen = JSON.parse(db.prepare('SELECT frozen_json FROM cloud_sync_outbox WHERE snapshot_id=?')
      .pluck().get(snapshot.snapshotId) as string) as {
        records: { recordId: string; createdAt: string; summary: boolean }[];
      };
    const refs = new Map(frozen.records.map(ref => [ref.recordId, ref]));
    frozen.records = oldOrder.map(recordId => ({ ...refs.get(recordId)!, createdAt: at(10) }));
    const messages = new Map(current.payload.messages.map(message => [message.id, message]));
    const expected: Envelope = {
      ...current,
      payload: { ...current.payload, messages: oldOrder.map((id, ordinal) => ({ ...messages.get(id)!, created_at: at(10), ordinal })) },
    };
    expected.digest = digestEnvelope(expected);
    db.prepare('UPDATE cloud_sync_outbox SET frozen_json=?,digest=? WHERE snapshot_id=?')
      .run(JSON.stringify(frozen), expected.digest, snapshot.snapshotId);
    db.prepare('DELETE FROM cloud_sync_outbox_records WHERE snapshot_id=?').run(snapshot.snapshotId);
    const pin = db.prepare('INSERT INTO cloud_sync_outbox_records(snapshot_id,ordinal,record_id) VALUES (?,?,?)');
    oldOrder.forEach((id, ordinal) => pin.run(snapshot.snapshotId, ordinal, id));
    const originalWire = canonicalize(expected);

    assert.equal(canonicalize(materializeSnapshot(db, snapshot.snapshotId)), originalWire);
    assert.equal(freezeSnapshot(db, target, 'app')?.digest, expected.digest, 'same-version retries do not recapture presentation');
    db.close(); db = new Database(filename);
    assert.equal(canonicalize(materializeSnapshot(db, snapshot.snapshotId)), originalWire, 'restart preserves the old projection receipt');
  } finally { db.close(); rmSync(folder, { recursive: true, force: true }); }
});

test('revised messages use their first event time across history indexing and new sync captures', async () => {
  const db = new Database(':memory:');
  try {
    setup(db);
    const store = createTestSessionStore(db);
    await store.commit('main', prepareOperation('main', { kind: 'checkpoint', expectedRevision: null, changeSet: {
      kind: 'checkpoint', branchId: 'b', newRecords: [
        { recordId: 'u1', message: { id: 'u', role: 'user', content: 'original question', timestamp: at(1) }, actor: { kind: 'main' } },
        { recordId: 'a', message: { id: 'a', role: 'assistant', content: 'answer', timestamp: at(2) }, actor: { kind: 'main' } },
      ],
    } }));
    await store.commit('main', prepareOperation('main', { kind: 'revise', expectedRevision: 1, changeSet: {
      kind: 'revise', branchId: 'b', messageId: 'u',
      newRecord: { recordId: 'u2', message: { id: 'u', role: 'user', content: 'revised question', timestamp: at(4) }, actor: { kind: 'app-op' } },
      contextUpdate: { segments: [{ kind: 'records', recordIds: ['u2', 'a'] }] },
    } }));
    const { branch, records } = readBranchSnapshot(store, 'main', 'b');
    const folded = foldEffectiveHistory(branch.records.map(id => records.get(id)!), branch.effective);
    assert.deepEqual(folded.map(record => [record.recordId, record.createdAt]), [['u2', at(1)], ['a', at(2)]]);
    assert.equal(folded[0].message.content, 'revised question');
    assert.equal(folded[0].message.timestamp, at(4), 'SDK record remains immutable; only display time is anchored');
    const indexed = indexHistoryPage(db, 'main', 'b');
    assert.deepEqual(indexed.groups.map(group => group.sources[0].recordId), ['u2', 'a']);
    assert.equal(indexed.timestamps.get('u2'), at(1));
    const snapshot = freezeSnapshot(db, target, 'app'); assert.ok(snapshot);
    const synced = materializeSnapshot(db, snapshot.snapshotId).payload!.messages;
    assert.deepEqual(synced.map(message => [message.id, message.created_at]), [['u2', at(1)], ['a', at(2)]]);
    assert.equal(synced[0].content, 'revised question');
  } finally { db.close(); }
});
