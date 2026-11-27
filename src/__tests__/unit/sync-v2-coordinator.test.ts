import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb } from '../../lib/db/migrations';
import { withSyncChanges } from '../../lib/sync/v2/changes';
import { syncTargetOnce } from '../../lib/sync/v2/coordinator';
import { freezeSnapshot } from '../../lib/sync/v2/snapshot';
import { SyncHTTPError, type RemoteSyncState, type SyncTransport } from '../../lib/sync/v2/transport';
import type { Envelope, TargetKey } from '../../lib/sync/v2/protocol';

const target: TargetKey = { serverIdentity: 'hub', origin: 'https://hub.example', tenantId: 't', userId: 'u' };
const credentials = { token: 'test-token' };
const capabilities = { protocolVersions: [2], projectionVersions: [1], digestAlgorithm: 'sha256-jcs-rfc8785', maxRequestBytes: 8388608, tombstone: true, serverIdentity: 'hub' };
function setup(ids = ['app'], path = ':memory:') {
  const db = new Database(path);
  db.pragma('foreign_keys=ON');
  initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  db.prepare('INSERT INTO cloud_sync_targets(target_key,server_identity,origin,tenant_id,user_id,enabled) VALUES (?,?,?,?,?,1)')
    .run('target', target.serverIdentity, target.origin, target.tenantId, target.userId);
  for (const id of ids) {
    withSyncChanges(db, changes => { db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(id); changes.create(id, 'native'); });
    db.prepare("INSERT INTO cloud_sync_bindings(target_key,app_session_id) VALUES ('target',?)").run(id);
  }
  return db;
}
function remote(envelope: Envelope): RemoteSyncState {
  return { sourceId: envelope.sourceId, version: envelope.version, snapshotId: envelope.snapshotId,
    digest: envelope.digest, kind: envelope.kind, status: envelope.kind === 'delete' ? 'deleted' : 'active' };
}
function mockTransport(overrides: Partial<SyncTransport> = {}): SyncTransport {
  return { capabilities: async () => capabilities, getState: async () => null,
    claim: async (_target, _id, sourceId) => ({ sourceId, version: '0', status: 'claimed-empty' }),
    put: async (_target, envelope) => ({ status: 'applied', state: remote(envelope) }), ...overrides };
}
function ack(db: Database.Database, id = 'app') {
  return db.prepare('SELECT CAST(version AS TEXT) FROM cloud_sync_ack WHERE app_session_id=?').pluck().get(id);
}

test('lost PUT response recovers by GET using the identical frozen identity, without a second PUT', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-recovery-'));
  const path = join(dir, 'db.sqlite');
  let db = setup(['app'], path); let now = 1000; let accepted: RemoteSyncState | null = null; let puts = 0;
  const transport = mockTransport({ getState: async () => accepted, put: async (_target, envelope) => {
    puts++; accepted = remote(envelope); throw new Error('response lost');
  } });
  try {
    assert.equal((await syncTargetOnce(db, target, transport, credentials, { now: () => now })).sessions[0].status, 'retry');
    assert.equal(ack(db), undefined);
    assert.equal(db.prepare('SELECT state FROM cloud_sync_outbox').pluck().get(), 'dispatched');
    db.close(); db = new Database(path); db.pragma('foreign_keys=ON');
    now += 10000;
    assert.equal((await syncTargetOnce(db, target, transport, credentials, { now: () => now })).sessions[0].status, 'acknowledged');
    assert.equal(ack(db), '1'); assert.equal(puts, 1);
    assert.equal(db.prepare('SELECT frozen_json FROM cloud_sync_outbox').pluck().get(), null);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a dispatched snapshot can be confirmed even when the newly advertised limit is smaller', async () => {
  const db = setup(); let now = 1000; let accepted: RemoteSyncState | null = null; let puts = 0;
  try {
    await syncTargetOnce(db, target, mockTransport({ put: async (_target, envelope) => {
      accepted = remote(envelope); puts++; throw new Error('lost');
    } }), credentials, { now: () => now });
    now += 10000;
    await syncTargetOnce(db, target, mockTransport({ capabilities: async () => ({ ...capabilities, maxRequestBytes: 1 }),
      getState: async () => accepted, put: async () => { puts++; throw new Error('must not resend'); } }), credentials, { now: () => now });
    assert.equal(ack(db), '1'); assert.equal(puts, 1);
  } finally { db.close(); }
});

test('claimed-empty after a crash retries the same dispatched envelope; first oversize never claims', async () => {
  const db = setup(); let claims = 0; const seen: Envelope[] = []; let now = 1000;
  try {
    const transport = mockTransport({ claim: async (_target, _id, sourceId) => { claims++; return { sourceId, version: '0', status: 'claimed-empty' }; },
      put: async (_target, envelope) => { seen.push(envelope); throw new Error('network'); } });
    await syncTargetOnce(db, target, transport, credentials, { now: () => now });
    now += 10000;
    await syncTargetOnce(db, target, { ...transport, getState: async () => ({ sourceId: seen[0].sourceId, version: '0', status: 'claimed-empty' }),
      put: async (_target, envelope) => { seen.push(envelope); return { status: 'duplicate', state: remote(envelope) }; } }, credentials, { now: () => now });
    assert.deepEqual(seen[0], seen[1]); assert.equal(claims, 1); assert.equal(ack(db), '1');
    withSyncChanges(db, changes => changes.touch('app'));
    await syncTargetOnce(db, target, { ...transport, capabilities: async () => ({ ...capabilities, maxRequestBytes: 1 }) }, credentials);
    assert.equal(claims, 1); assert.equal(ack(db), '1');
    assert.equal(db.prepare('SELECT state FROM cloud_sync_outbox WHERE version=2').pluck().get(), 'blocked');
  } finally { db.close(); }
});

test('late replace reply after final deletion cannot confirm the tombstone or restore its cancelled body', async () => {
  const db = setup(); let released!: () => void; let entered!: () => void; let sent: Envelope | undefined;
  const gate = new Promise<void>(resolve => { released = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  try {
    const run = syncTargetOnce(db, target, mockTransport({ put: async (_target, envelope) => { sent = envelope; entered(); await gate; return { status: 'applied', state: remote(envelope) }; } }), credentials);
    await started;
    withSyncChanges(db, changes => { db.exec("DELETE FROM chat_sessions WHERE id='app'"); changes.remove('app'); });
    released();
    assert.equal((await run).sessions[0].status, 'paused'); assert.equal(ack(db), undefined);
    assert.equal(db.prepare('SELECT frozen_json FROM cloud_sync_outbox').pluck().get(), null);
    await syncTargetOnce(db, target, mockTransport({ getState: async () => remote(sent!),
      put: async (_target, envelope) => { assert.equal(envelope.kind, 'delete'); return { status: 'applied', state: remote(envelope) }; } }), credentials);
    assert.equal(ack(db), '2');
    assert.equal(db.prepare('SELECT kind FROM cloud_sync_ack').pluck().get(), 'delete');
  } finally { released(); db.close(); }
});

test('a lower receipt never clears changes committed while the request is in flight', async () => {
  const db = setup(); let once = true;
  const transport = mockTransport({ put: async (_target, envelope) => {
    if (once) { once = false; withSyncChanges(db, changes => changes.touch('app')); }
    return { status: 'applied', state: remote(envelope) };
  } });
  try {
    await syncTargetOnce(db, target, transport, credentials);
    assert.equal(ack(db), '1');
    assert.equal(db.prepare('SELECT current_version FROM cloud_sync_sessions').pluck().get(), 2);
    await syncTargetOnce(db, target, transport, credentials);
    assert.equal(ack(db), '2');
  } finally { db.close(); }
});

test('unknown remote identity stops the session persistently; another session can still complete', async () => {
  const db = setup(['app', 'other']); let requests = 0;
  const transport = mockTransport({ put: async (_target, envelope) => {
    requests++;
    return envelope.appSessionId === 'app'
      ? { status: 'superseded', state: { ...remote(envelope), version: '9', snapshotId: '99999999-9999-9999-9999-999999999999' } }
      : { status: 'applied', state: remote(envelope) };
  } });
  try {
    const result = await syncTargetOnce(db, target, transport, credentials);
    assert.equal(result.sessions.find(item => item.appSessionId === 'app')?.status, 'conflict');
    assert.equal(ack(db), undefined); assert.equal(ack(db, 'other'), '1');
    withSyncChanges(db, changes => changes.touch('app'));
    await syncTargetOnce(db, target, transport, credentials);
    assert.equal(requests, 2, 'new local edits must not bypass an unresolved remote conflict');
  } finally { db.close(); }
});

test('expired sender cannot acknowledge after a new sender takes over', async () => {
  const db = setup(); let now = 1000;
  let release!: () => void; let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const oldTransport = mockTransport({ put: async (_target, envelope) => { entered(); await gate; return { status: 'applied', state: remote(envelope) }; } });
  try {
    const oldRun = syncTargetOnce(db, target, oldTransport, credentials, { now: () => now, leaseMs: 100 });
    await started;
    assert.equal((await syncTargetOnce(db, target, mockTransport(), credentials, { now: () => now, leaseMs: 100 })).sessions[0].status, 'busy');
    now = 1200;
    await syncTargetOnce(db, target, mockTransport(), credentials, { now: () => now, leaseMs: 100 });
    release();
    assert.equal((await oldRun).sessions[0].status, 'busy');
    assert.equal(ack(db), '1');
  } finally { release(); db.close(); }
});

test('unsupported capabilities, inactive cutover and pending source never claim; 401 pauses the target', async () => {
  const db = setup(); let claims = 0;
  const transport = mockTransport({ claim: async () => { claims++; throw new SyncHTTPError(401); } });
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='legacy'");
    assert.equal((await syncTargetOnce(db, target, transport, credentials)).status, 'not-ready');
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    assert.equal((await syncTargetOnce(db, target, mockTransport({ capabilities: async () => ({ ...capabilities, tombstone: false }) }), credentials)).status, 'unsupported');
    db.exec("UPDATE cloud_sync_sessions SET origin='pending'");
    await syncTargetOnce(db, target, transport, credentials);
    assert.equal(claims, 0);
    db.exec("UPDATE cloud_sync_sessions SET origin='native'");
    assert.equal((await syncTargetOnce(db, target, transport, credentials)).status, 'unauthorized');
    assert.equal(db.prepare('SELECT enabled FROM cloud_sync_targets').pluck().get(), 0);
  } finally { db.close(); }
});

test('GET may confirm only a locally known higher snapshot, never just a higher version number', async () => {
  const db = setup();
  try {
    const first = freezeSnapshot(db, target, 'app')!;
    db.prepare("UPDATE cloud_sync_outbox SET state='dispatched' WHERE snapshot_id=?").run(first.snapshotId);
    withSyncChanges(db, changes => changes.touch('app'));
    const second = freezeSnapshot(db, target, 'app')!;
    const sourceId = db.prepare('SELECT source_id FROM cloud_sync_identity').pluck().get() as string;
    const transport = mockTransport({ getState: async () => ({ sourceId, version: second.version, snapshotId: second.snapshotId, digest: second.digest, kind: 'replace', status: 'active' }),
      put: async () => { throw new Error('must not resend'); } });
    await syncTargetOnce(db, target, transport, credentials);
    assert.equal(ack(db), '2');
    assert.equal(db.prepare("SELECT COUNT(*) FROM cloud_sync_outbox WHERE state='acknowledged'").pluck().get(), 2);
  } finally { db.close(); }
});

test('native source cannot bypass legacy claim restrictions through GET recovery', async () => {
  const db = setup(); let puts = 0;
  try {
    const sourceId = db.prepare('SELECT source_id FROM cloud_sync_identity').pluck().get() as string;
    const result = await syncTargetOnce(db, target, mockTransport({ getState: async () => ({ sourceId, version: '0', status: 'claimed-legacy' }),
      put: async (_target, envelope) => { puts++; return { status: 'applied', state: remote(envelope) }; } }), credentials);
    assert.equal(result.sessions[0].status, 'conflict'); assert.equal(puts, 0); assert.equal(ack(db), undefined);
  } finally { db.close(); }
});

test('an oversized unknown dispatch retains its frozen body until a newer known snapshot is acknowledged', async () => {
  const db = setup(); let now = 1000; let sourceId = '';
  try {
    await syncTargetOnce(db, target, mockTransport({ put: async (_target, envelope) => { sourceId = envelope.sourceId; throw new Error('unknown outcome'); } }), credentials, { now: () => now });
    now += 10000;
    const empty: RemoteSyncState = { sourceId, version: '0', status: 'claimed-empty' };
    await syncTargetOnce(db, target, mockTransport({ capabilities: async () => ({ ...capabilities, maxRequestBytes: 1 }), getState: async () => empty }), credentials, { now: () => now });
    assert.equal(db.prepare('SELECT state FROM cloud_sync_outbox WHERE version=1').pluck().get(), 'dispatched');
    assert.ok(db.prepare('SELECT frozen_json FROM cloud_sync_outbox WHERE version=1').pluck().get());
    withSyncChanges(db, changes => changes.touch('app'));
    await syncTargetOnce(db, target, mockTransport({ getState: async () => empty, put: async (_target, envelope) => {
      assert.equal(envelope.version, '2');
      assert.ok(db.prepare('SELECT frozen_json FROM cloud_sync_outbox WHERE version=1').pluck().get());
      return { status: 'applied', state: remote(envelope) };
    } }), credentials, { now: () => now });
    assert.equal(ack(db), '2');
    assert.equal(db.prepare('SELECT frozen_json FROM cloud_sync_outbox WHERE version=1').pluck().get(), null);
  } finally { db.close(); }
});

test('a sender expiring before freeze cannot enqueue a snapshot or dispatch it', async () => {
  const db = setup();
  let puts = 0;
  const transport = mockTransport({ put: async () => { puts++; throw new Error('unexpected PUT'); } });
  try {
    const now = () => db.prepare('SELECT 1 FROM cloud_sync_sender_leases').get() ? 200 : 100;
    await syncTargetOnce(db, target, transport, credentials, { now, leaseMs: 10 });
    assert.equal(db.prepare('SELECT count(*) FROM cloud_sync_outbox').pluck().get(), 0);
    assert.equal(db.prepare('SELECT count(*) FROM cloud_sync_outbox_records').pluck().get(), 0);
    assert.equal(puts, 0);
  } finally { db.close(); }
});

test('a late replace conflict cannot prevent sending the newer delete', async () => {
  const db = setup();
  const sent: string[] = [];
  const transport = mockTransport({ put: async (_target, envelope) => {
    sent.push(envelope.kind);
    if (envelope.kind === 'replace') {
      withSyncChanges(db, changes => changes.remove('app'));
      return { status: 'conflict', state: remote(envelope) };
    }
    return { status: 'applied', state: remote(envelope) };
  } });
  try {
    await syncTargetOnce(db, target, transport, credentials);
    assert.equal((await syncTargetOnce(db, target, transport, credentials)).sessions[0].status, 'acknowledged');
    assert.deepEqual(sent, ['replace', 'delete']);
  } finally { db.close(); }
});

test('temporary SQLite contention during snapshot capture retries the same version', async t => {
  const db = setup();
  const original = db.prepare.bind(db);
  let inject = true;
  t.mock.method(db, 'prepare', (sql: string) => {
    if (inject && sql.includes('SELECT id,title,created_at')) {
      inject = false;
      throw Object.assign(new Error('database is busy'), {code:'SQLITE_BUSY'});
    }
    return original(sql);
  });
  let clock = 1000;
  const sync = () => syncTargetOnce(db,target,mockTransport(),credentials,{now:()=>clock});
  try {
    assert.equal((await sync()).sessions[0].status,'retry');
    clock += 10000;
    assert.equal((await sync()).sessions[0].status,'acknowledged');
    assert.equal(ack(db),'1');
  } finally { db.close(); }
});

test('an invalid snapshot blocks only its current source version', async t => {
  const db = setup();
  const original = db.prepare.bind(db);
  let captures = 0;
  t.mock.method(db, 'prepare', (sql: string) => {
    if (sql.includes('SELECT id,title,created_at') && ++captures === 1) throw new Error('invalid projection');
    return original(sql);
  });
  const sync = () => syncTargetOnce(db,target,mockTransport(),credentials);
  try {
    assert.equal((await sync()).sessions[0].status,'blocked');
    assert.equal((await sync()).sessions[0].status,'blocked');
    assert.equal(captures,1);
    withSyncChanges(db, changes => { db.exec("UPDATE chat_sessions SET title='corrected' WHERE id='app'"); changes.touch('app'); });
    assert.equal((await sync()).sessions[0].status,'acknowledged');
    assert.equal(ack(db),'2');
  } finally { db.close(); }
});
