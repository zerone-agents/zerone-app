import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { SessionCloseTimeoutError } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createSessionRuntime, createAppSessionRuntime, createAppOperationRuntime, createBackgroundSessionRuntime } from '../../lib/session-store/runtime';

test('all App runtime scopes explicitly disable workspace file snapshots', async () => {
  const db = fixture();
  try {
    const factories = [
      () => createAppSessionRuntime('app', 'chat', { db }),
      () => createAppOperationRuntime('app', { db }),
      () => createBackgroundSessionRuntime({ kind: 'chat', appSessionId: 'app' }, { db }),
      () => createBackgroundSessionRuntime({ kind: 'system', name: 'dreaming' }, { db }),
    ];
    for (const create of factories) {
      const runtime = await create();
      try {
        assert.equal(runtime.agentOptions.enableFileRevert, false);
        assert.equal(Object.hasOwn(runtime.agentOptions, 'snapshotEngine'), true);
        assert.equal(runtime.agentOptions.snapshotEngine, undefined);
      } finally { await runtime.close(); }
    }
  } finally { db.close(); }
});

test('Dreaming owns an independent system scope without creating a chat', async () => {
  const db = fixture();
  const runtime = await createBackgroundSessionRuntime({ kind: 'system', name: 'dreaming' }, { db });
  try {
    const id = runtime.agentOptions.sessionId!;
    const scope = db.prepare('SELECT app_session_id FROM sdk_session_bindings WHERE session_id=?').pluck().get(id);
    assert.equal(scope, 'system:dreaming');
    assert.equal(db.prepare('SELECT count(*) FROM chat_sessions').pluck().get(), 1);
    await runtime.coordinator.execute(id, { kind: 'save-todos', todos: [] });
    await runtime.close();
    assert.equal(db.prepare('SELECT count(*) FROM sdk_background_generations WHERE settled_at IS NOT NULL').pluck().get(), 1);
    assert.equal(db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE state!='handed-off'").pluck().get(), 0);
    await assert.rejects(createSessionRuntime({ appSessionId: String(scope), sessionId: 'fake', rootSessionId: 'fake' }, { appSessionId: String(scope), generationId: 'fake' }, { db }), /scope/);
  } finally { await runtime.close(); db.close(); }
});

test('summary background roots belong to their source chat and are distinct per run', async () => {
  const db = fixture();
  const first = await createBackgroundSessionRuntime({ kind: 'chat', appSessionId: 'app' }, { db });
  const second = await createBackgroundSessionRuntime({ kind: 'chat', appSessionId: 'app' }, { db });
  try {
    assert.notEqual(first.agentOptions.sessionId, second.agentOptions.sessionId);
    assert.equal(db.prepare("SELECT count(*) FROM sdk_session_bindings WHERE app_session_id='app'").pluck().get(), 2);
    assert.equal(db.prepare("SELECT sdk_session_id FROM chat_sessions WHERE id='app'").pluck().get(), '');
  } finally { await first.close(); await second.close(); db.close(); }
});

function fixture() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions (id) VALUES ('app')");
  registerNativeFixtureSessions(db);
  return db;
}

test('runtime holds its lease through close timeout completion, then seals without closing the shared database', async () => {
  const db = fixture();
  const runtime = await createSessionRuntime(
    { appSessionId: 'app', sessionId: 'root', rootSessionId: 'root' },
    { appSessionId: 'app', generationId: 'generation' }, { db },
  );
  let complete!: (value: { status: 'committed' }) => void;
  const completion = new Promise<{ status: 'committed' }>(resolve => { complete = resolve; });
  runtime.attach({ close: async () => { throw new SessionCloseTimeoutError('root', 1, undefined, completion); } });
  let closed = false;
  const closing = runtime.close().then(() => { closed = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, false);
    assert.equal(runtime.isStopped, false);
    assert.ok(db.prepare('SELECT owner_id FROM sdk_root_leases').pluck().get());
    assert.equal(db.prepare('SELECT sealed FROM sdk_generation_control').pluck().get(), 0);
    await runtime.coordinator.execute('root', { kind: 'save-todos', todos: [] });
    complete({ status: 'committed' });
    await closing;
    assert.equal(runtime.isStopped, true);
    assert.equal(db.prepare('SELECT owner_id FROM sdk_root_leases').pluck().get(), null);
    assert.equal(db.prepare('SELECT sealed FROM sdk_generation_control').pluck().get(), 1);
    await runtime.close();
    await assert.rejects(runtime.coordinator.execute('root', { kind: 'save-todos', todos: [] }), /sealed/);
    assert.equal(db.open, true);
  } finally { complete({ status: 'committed' }); await closing; db.close(); }
});

test('failed completion preserves journal and never seals a successful generation', async () => {
  const db = fixture();
  const runtime = await createSessionRuntime(
    { appSessionId: 'app', sessionId: 'root', rootSessionId: 'root' },
    { appSessionId: 'app', generationId: 'failed' }, { db },
  );
  const failure = new Error('checkpoint read failed before prepare');
  runtime.attach({ close: async () => {
    throw new SessionCloseTimeoutError('root', 1, undefined, Promise.resolve({ status: 'failed', error: failure }));
  } });
  try {
    await assert.rejects(runtime.close(), error => error === failure);
    assert.equal(runtime.isStopped, true);
    assert.equal(db.prepare('SELECT sealed FROM sdk_generation_control').pluck().get(), 0);
    assert.equal(db.prepare('SELECT owner_id FROM sdk_root_leases').pluck().get(), null);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_operation_journal').pluck().get(), 1);
  } finally { db.close(); }
});

test('a close timeout without completion does not claim writers stopped or release its lease', async () => {
  const db = fixture();
  const runtime = await createSessionRuntime(
    { appSessionId: 'app', sessionId: 'unsettled', rootSessionId: 'unsettled' },
    { appSessionId: 'app', generationId: 'unsettled' }, { db },
  );
  const timeout = new SessionCloseTimeoutError('unsettled', 1);
  runtime.attach({ close: async () => { throw timeout; } });
  try {
    await assert.rejects(runtime.close(), error => error === timeout);
    assert.equal(runtime.isStopped, false);
    assert.ok(db.prepare('SELECT owner_id FROM sdk_root_leases').pluck().get());
    assert.equal(db.prepare('SELECT sealed FROM sdk_generation_control').pluck().get(), 0);
    await assert.rejects(createSessionRuntime(
      { appSessionId: 'app', sessionId: 'unsettled', rootSessionId: 'unsettled' },
      { appSessionId: 'app', generationId: 'replacement' }, { db },
    ), /busy/);
  } finally { db.close(); }
});

test('runtime refuses a scope change and cannot acquire an already leased root', async () => {
  const db = fixture();
  const binding = { appSessionId: 'app', sessionId: 'root', rootSessionId: 'root' };
  const runtime = await createSessionRuntime(binding, { appSessionId: 'app', generationId: 'first' }, { db });
  try {
    await assert.rejects(createSessionRuntime(binding, { appSessionId: 'app', generationId: 'second' }, { db }), /busy/);
    await assert.rejects(createSessionRuntime({ ...binding, appSessionId: 'other' }, { appSessionId: 'other', generationId: 'third' }, { db }), /scope|binding/);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_generation_control').pluck().get(), 1);
  } finally { await runtime.close(); db.close(); }
});

test('App runtime assigns a stable SDK identity independently of the App ID', async () => {
  const db = fixture();
  const first = await createAppSessionRuntime('app', 'first', { db });
  const sdkId = first.agentOptions.sessionId;
  try {
    assert.ok(sdkId);
    assert.notEqual(sdkId, 'app');
    assert.equal(db.prepare("SELECT sdk_session_id FROM chat_sessions WHERE id='app'").pluck().get(), sdkId);
    await first.close();
    const second = await createAppSessionRuntime('app', 'second', { db });
    try { assert.equal(second.agentOptions.sessionId, sdkId); }
    finally { await second.close(); }
  } finally { await first.close(); db.close(); }
});
