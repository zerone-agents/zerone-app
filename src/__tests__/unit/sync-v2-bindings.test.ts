import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { withSyncChanges } from '../../lib/sync/v2/changes';
import { configureSync, getSyncStatus, pauseTarget, reconcileSyncAccount } from '../../lib/sync/v2/bindings';
import { freezeSnapshot } from '../../lib/sync/v2/snapshot';
import { syncTargetOnce } from '../../lib/sync/v2/coordinator';
import { SyncHTTPError, type SyncTransport } from '../../lib/sync/v2/transport';
import type { TargetKey } from '../../lib/sync/v2/protocol';

const target: TargetKey = { serverIdentity: 'hub', origin: 'https://hub.example', tenantId: 'tenant', userId: 'user' };
function create(db: Database.Database, id: string, origin: 'native' | 'pending' = 'native') {
  withSyncChanges(db, changes => { db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(id); changes.create(id, origin); });
}
function database() { const db = new Database(':memory:'); initDb(db); db.exec("UPDATE sdk_store_control SET cutover_state='active'"); return db; }

test('explicit selection is atomic; includeFuture grants only newly created native sessions', () => {
  const db = database();
  try {
    create(db, 'old'); create(db, 'selected'); create(db, 'legacy', 'pending');
    assert.throws(() => configureSync(db, target, { sessionIds: ['selected', 'legacy'], includeFuture: true }), /pending|eligible/);
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_targets').pluck().get(), 0);
    configureSync(db, target, { sessionIds: ['selected'], includeFuture: true });
    create(db, 'future'); create(db, 'pending-future', 'pending');
    db.exec("UPDATE cloud_sync_sessions SET origin='imported' WHERE app_session_id='legacy'");
    withSyncChanges(db, changes => changes.touch('legacy'));
    assert.deepEqual(getSyncStatus(db, target).sessions.map(session => session.appSessionId).sort(), ['future', 'selected']);
    assert.equal(freezeSnapshot(db, target, 'old'), null);
    assert.equal(freezeSnapshot(db, target, 'legacy'), null);
  } finally { db.close(); }
});

test('deselection stops live snapshots but retains the original target for final deletion', () => {
  const db = database();
  try {
    create(db, 'app'); configureSync(db, target, { sessionIds: ['app'], includeFuture: false });
    configureSync(db, target, { sessionIds: [], includeFuture: false });
    assert.equal(freezeSnapshot(db, target, 'app'), null);
    withSyncChanges(db, changes => { db.exec("DELETE FROM chat_sessions WHERE id='app'"); changes.remove('app'); });
    assert.equal(freezeSnapshot(db, target, 'app')?.kind, 'delete');
    const other = { ...target, userId: 'other' };
    configureSync(db, other, { sessionIds: [], includeFuture: false });
    assert.equal(freezeSnapshot(db, other, 'app'), null);
    assert.equal(getSyncStatus(db, target).enabled, false);
  } finally { db.close(); }
});

test('account changes revoke old consent; returning or logging in never re-enables it', () => {
  const db = database();
  try {
    create(db, 'app'); configureSync(db, target, { sessionIds: ['app'], includeFuture: true });
    reconcileSyncAccount(db, { origin: target.origin, tenantId: target.tenantId, userId: 'other' });
    assert.equal(getSyncStatus(db, target).enabled, false);
    reconcileSyncAccount(db, target);
    assert.equal(getSyncStatus(db, target).enabled, false);
    create(db, 'later');
    assert.deepEqual(getSyncStatus(db, target).sessions.map(session => session.appSessionId), ['app']);
    configureSync(db, target, { sessionIds: ['app'], includeFuture: false });
    pauseTarget(db, target);
    assert.equal(getSyncStatus(db, target).enabled, false);
  } finally { db.close(); }
});

test('a late capability failure from revoked consent cannot disable reauthorized sync', async () => {
  const db = database(); let release!: () => void; let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const transport: SyncTransport = {
    capabilities: async () => { entered(); await gate; throw new SyncHTTPError(401); },
    claim: async () => { throw new Error('must not claim'); }, put: async () => { throw new Error('must not put'); }, getState: async () => { throw new Error('must not get'); },
  };
  try {
    create(db, 'app'); configureSync(db, target, { sessionIds: ['app'], includeFuture: false });
    const run = syncTargetOnce(db, target, transport, { token: 'old-token' }); await started;
    pauseTarget(db, target); configureSync(db, target, { sessionIds: ['app'], includeFuture: false });
    release();
    assert.equal((await run).status, 'paused');
    assert.equal(getSyncStatus(db, target).enabled, true);
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_target_diagnostics').pluck().get(), 0);
  } finally { release(); db.close(); }
});
