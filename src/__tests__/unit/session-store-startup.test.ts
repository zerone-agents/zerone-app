import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { getDb, closeDb } from '../../lib/db/connection';
import { resetStaleRuntimeState, acquireSessionLock, renewSessionLock } from '../../lib/db/locks';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { StreamControlSession } from '../../lib/live-stream/control-session';
import type { StreamGenerationInventory } from '../../lib/live-stream/protocol';

test('startup preserves another runtime lease, generation and pending journal', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions (id,runtime_status) VALUES ('active','running'),('stale','running'),('legacy-live','running')");
  registerNativeFixtureSessions(db);
  const streams = new StreamGenerationStore(db);
  for (const id of ['active', 'stale', 'legacy-live']) streams.registerStreamGeneration(id, 'g', 1);
  const runtime = await createAppSessionRuntime('active', 'g', { db });
  assert.equal(acquireSessionLock('legacy-live', 'held', 'another-process'), true);
  const journal = db.prepare('SELECT * FROM sdk_operation_journal').all();
  const leases = db.prepare('SELECT * FROM sdk_root_leases').all();
  try {
    resetStaleRuntimeState();
    assert.equal(db.prepare("SELECT runtime_status FROM chat_sessions WHERE id='active'").pluck().get(), 'running');
    assert.equal(db.prepare("SELECT runtime_status FROM chat_sessions WHERE id='legacy-live'").pluck().get(), 'running');
    assert.equal(db.prepare("SELECT runtime_status FROM chat_sessions WHERE id='stale'").pluck().get(), 'idle');
    assert.equal(streams.listGenerationInventory('active').activeGeneration?.state, 'running');
    assert.equal(streams.listGenerationInventory('legacy-live').activeGeneration?.state, 'running');
    assert.equal(streams.listGenerationInventory('stale').activeGeneration?.state, 'interrupted');
    assert.deepEqual(db.prepare('SELECT * FROM sdk_operation_journal').all(), journal);
    assert.deepEqual(db.prepare('SELECT * FROM sdk_root_leases').all(), leases);
    assert.equal(db.prepare('SELECT lock_id FROM session_runtime_locks').pluck().get(), 'held');
  } finally { await runtime.close(); closeDb(); }
});

test('an expired legacy lease cannot be revived by renew', () => {
  const db = getDb();
  db.exec("INSERT INTO chat_sessions (id) VALUES ('expired')");
  registerNativeFixtureSessions(db);
  acquireSessionLock('expired', 'old', 'owner');
  db.exec("UPDATE session_runtime_locks SET expires_at='2000-01-01 00:00:00' WHERE session_id='expired'");
  try { assert.equal(renewSessionLock('expired', 'old'), false); }
  finally { closeDb(); }
});

test('restart interrupts orphaned SDK streams without deleting their recovery evidence', () => {
  const db = getDb();
  db.exec("INSERT INTO chat_sessions (id,runtime_status) VALUES ('orphan','running')");
  registerNativeFixtureSessions(db);
  const streams = new StreamGenerationStore(db);
  streams.registerStreamGeneration('orphan', 'g', 1);
  db.exec("INSERT INTO sdk_generation_control VALUES ('orphan','g',0); INSERT INTO sdk_generation_producers VALUES ('orphan','g','old-producer',0)");
  const producers = db.prepare("SELECT * FROM sdk_generation_producers WHERE app_session_id='orphan'").all();
  const journal = db.prepare('SELECT * FROM sdk_operation_journal').all();
  const inventories: StreamGenerationInventory[] = [];
  const control = new StreamControlSession(streams, message => {
    if (message.type === 'stream.generation-inventory') inventories.push(message);
  });
  try {
    resetStaleRuntimeState();
    control.handle({ type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['orphan'] });
    assert.equal(inventories[0].activeGeneration?.state, 'interrupted');
    assert.equal(db.prepare("SELECT runtime_status FROM chat_sessions WHERE id='orphan'").pluck().get(), 'idle');
    assert.deepEqual(db.prepare("SELECT * FROM sdk_generation_producers WHERE app_session_id='orphan'").all(), producers);
    assert.deepEqual(db.prepare('SELECT * FROM sdk_operation_journal').all(), journal);
    assert.equal(streams.readPersistedGeneration('orphan', 'g'), null);
    const revision = inventories[0].inventoryRevision;
    resetStaleRuntimeState();
    assert.equal(streams.listGenerationInventory('orphan').inventoryRevision, revision);
  } finally { control.dispose(); closeDb(); }
});

test('restart reclaims a dead process before its leases expire, but preserves live and unknown owners', t => {
  const db = getDb();
  const streams = new StreamGenerationStore(db);
  const owners = ['dead-owner', 'live-owner', 'unknown-owner'];
  db.exec("INSERT INTO chat_sessions (id,runtime_status) VALUES ('dead-owner','running'),('live-owner','running'),('unknown-owner','running')");
  registerNativeFixtureSessions(db);
  const expires = Date.now() + 600_000;
  for (const id of owners) {
    streams.registerStreamGeneration(id, 'g', 1);
    db.prepare('INSERT INTO sdk_session_bindings VALUES (?,?,?)').run(id, id, id);
    db.prepare('INSERT INTO sdk_generation_control VALUES (?,?,0)').run(id, 'g');
    const owner = id === 'dead-owner' ? 'process:12345:nonce' : id === 'live-owner' ? `process:${process.pid}:nonce` : 'legacy-uuid';
    db.prepare('INSERT INTO sdk_root_leases VALUES (?,1,?,?,?)').run(id, owner, 'token', expires);
    acquireSessionLock(id, 'held', 'owner', 600);
    db.prepare('UPDATE session_runtime_locks SET owner=? WHERE session_id=?').run(owner, id);
  }
  t.mock.method(process, 'kill', (pid: number, signal: number) => {
    assert.equal(signal, 0);
    if (pid === 12345) throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    return true;
  });
  try {
    resetStaleRuntimeState();
    assert.equal(streams.listGenerationInventory('dead-owner').activeGeneration?.state, 'interrupted');
    assert.equal(streams.listGenerationInventory('live-owner').activeGeneration?.state, 'running');
    assert.equal(streams.listGenerationInventory('unknown-owner').activeGeneration?.state, 'running');
    assert.equal(db.prepare("SELECT owner_id FROM sdk_root_leases WHERE root_session_id='dead-owner'").pluck().get(), 'process:12345:nonce');
    assert.equal(db.prepare("SELECT runtime_status FROM chat_sessions WHERE id='dead-owner'").pluck().get(), 'idle');
    // A lease that was live during startup must still converge after expiry.
    t.mock.method(Date, 'now', () => expires + 1);
    resetStaleRuntimeState();
    assert.equal(streams.listGenerationInventory('unknown-owner').activeGeneration?.state, 'interrupted');
    assert.equal(streams.listGenerationInventory('live-owner').activeGeneration?.state, 'interrupted');
  } finally { closeDb(); }
});

test('startup recovery revisits leases that expire while the renderer stays connected', t => {
  const envKeys = ['ZERONE', 'ZERONE_DEPLOYMENT_ID', 'ZERONE_DEPLOYMENT_FINGERPRINT'] as const;
  const previousEnv = envKeys.map(key => process.env[key]);
  const db = getDb();
  db.exec("INSERT INTO chat_sessions (id,runtime_status) VALUES ('expires-later','running')");
  registerNativeFixtureSessions(db);
  new StreamGenerationStore(db).registerStreamGeneration('expires-later', 'g', 1);
  db.exec("INSERT INTO sdk_generation_control VALUES ('expires-later','g',0)");
  acquireSessionLock('expires-later', 'late-lock', 'legacy-owner', 600);
  db.exec("UPDATE session_runtime_locks SET owner='legacy-owner' WHERE session_id='expires-later'");
  const expiry = Date.now() + 601_000;
  closeDb();
  let recover: (() => void) | undefined;
  const realSetInterval = globalThis.setInterval;
  const clear = t.mock.method(globalThis, 'clearInterval');
  const timer = t.mock.method(globalThis, 'setInterval', (callback: () => void, ms?: number) => {
    assert.equal(ms, 30_000);
    recover = callback;
    return realSetInterval(callback, ms);
  });
  const inventories: StreamGenerationInventory[] = [];
  let control: StreamControlSession | undefined;
  try {
    process.env.ZERONE = '1';
    process.env.ZERONE_DEPLOYMENT_ID = 'runtime-recovery-test';
    process.env.ZERONE_DEPLOYMENT_FINGERPRINT = 'a'.repeat(64);
    const reopened = getDb();
    const streams = new StreamGenerationStore(reopened);
    assert.equal(streams.listGenerationInventory('expires-later').activeGeneration?.state, 'running');
    control = new StreamControlSession(streams, message => {
      if (message.type === 'stream.generation-inventory') inventories.push(message);
    });
    control.handle({ type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['expires-later'] });
    assert.equal(timer.mock.callCount(), 1);
    assert.ok(recover);
    t.mock.method(Date, 'now', () => expiry);
    recover();
    assert.deepEqual(inventories.map(value => value.activeGeneration?.state), ['running', 'interrupted']);
    assert.equal(reopened.prepare("SELECT runtime_status FROM chat_sessions WHERE id='expires-later'").pluck().get(), 'idle');
  } finally {
    control?.dispose();
    closeDb();
    envKeys.forEach((key, i) => {
      if (previousEnv[i] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[i];
    });
  }
  assert.equal(clear.mock.callCount(), 1);
});
