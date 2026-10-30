import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { getDb, closeDb } from '../../lib/db/connection';
import { appendAppMessage, rollbackAppMessage, MessageVersionConflict } from '../../lib/session-store/app-operations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';

test('rollback removes the selected first turn from the current branch without deleting its records', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('rollback-first')");
  registerNativeFixtureSessions(db);
  try {
    const first = await appendAppMessage('rollback-first', 'user', 'restore this prompt');
    await appendAppMessage('rollback-first', 'assistant', 'answer');
    const result = await rollbackAppMessage('rollback-first', first.sources[0]);
    assert.equal(result.promptToRestore, 'restore this prompt');
    assert.equal(result.deletedCount, 2);
    assert.equal(result.filesChanged, false);
    const empty = await readAppHistory(db, 'rollback-first');
    assert.ok(empty);
    assert.equal(empty.messages.length, 0);
    const runtime = await createAppOperationRuntime('rollback-first');
    try {
      const old = await runtime.store.loadHistory(first.sources[0].sessionId, first.sources[0].branchId);
      assert.deepEqual(old.records.map(record => record.message.content), ['restore this prompt', 'answer']);
    } finally { await runtime.close(); }
    await assert.rejects(rollbackAppMessage('rollback-first', first.sources[0]), MessageVersionConflict);
    const next = await appendAppMessage('rollback-first', 'user', 'new turn');
    assert.notEqual(next.sources[0].branchId, first.sources[0].branchId);
  } finally { closeDb(); }
});

test('rollback preview leaves history intact and commit retains the preceding turn', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('rollback-later')");
  registerNativeFixtureSessions(db);
  try {
    await appendAppMessage('rollback-later', 'user', 'first');
    await appendAppMessage('rollback-later', 'assistant', 'first answer');
    const selected = await appendAppMessage('rollback-later', 'user', 'second');
    await appendAppMessage('rollback-later', 'assistant', 'second answer');
    const preview = await rollbackAppMessage('rollback-later', selected.sources[0], true);
    assert.equal(preview.deletedCount, 2);
    const before = await readAppHistory(db, 'rollback-later');
    assert.ok(before);
    assert.equal(before.messages.length, 4);
    assert.deepEqual(await rollbackAppMessage('rollback-later', selected.sources[0]), preview);
    const after = await readAppHistory(db, 'rollback-later');
    assert.ok(after);
    assert.deepEqual(after.messages.map(message => message.content), ['first', 'first answer']);
  } finally { closeDb(); }
});
