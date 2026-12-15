import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

test('rollback preview leaves history intact and commit retains the preceding turn without changing files', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-rollback-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const edited = path.join(workspace, 'edited.txt');
  const deleted = path.join(workspace, 'deleted.txt');
  const added = path.join(workspace, 'added.txt');
  fs.writeFileSync(edited, 'original');
  fs.writeFileSync(deleted, 'original');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  db.prepare('INSERT INTO chat_sessions(id, working_directory, workspace_directory) VALUES (?, ?, ?)')
    .run('rollback-later', workspace, workspace);
  registerNativeFixtureSessions(db);
  try {
    await appendAppMessage('rollback-later', 'user', 'first');
    await appendAppMessage('rollback-later', 'assistant', 'first answer');
    const selected = await appendAppMessage('rollback-later', 'user', 'second');
    await appendAppMessage('rollback-later', 'assistant', 'second answer');
    fs.writeFileSync(edited, 'keep the latest edit');
    fs.unlinkSync(deleted);
    fs.writeFileSync(added, 'keep the new file');
    const preview = await rollbackAppMessage('rollback-later', selected.sources[0], true);
    assert.equal(preview.deletedCount, 2);
    const before = await readAppHistory(db, 'rollback-later');
    assert.ok(before);
    assert.equal(before.messages.length, 4);
    assert.deepEqual(await rollbackAppMessage('rollback-later', selected.sources[0]), preview);
    const after = await readAppHistory(db, 'rollback-later');
    assert.ok(after);
    assert.deepEqual(after.messages.map(message => message.content), ['first', 'first answer']);
    assert.equal(fs.readFileSync(edited, 'utf8'), 'keep the latest edit');
    assert.equal(fs.readFileSync(added, 'utf8'), 'keep the new file');
    assert.equal(fs.existsSync(deleted), false);
  } finally { closeDb(); }
});
