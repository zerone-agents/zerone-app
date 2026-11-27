import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { getDb, closeDb } from '../../lib/db/connection';
import { resetStaleRuntimeState, acquireSessionLock, renewSessionLock } from '../../lib/db/locks';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';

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
