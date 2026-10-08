import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { settleBeforeShutdown } from '../../lib/db/shutdown';

test('shutdown keeps SQLite open until the last checkpoint settles', async () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE checkpoints (id TEXT)');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const shutdown = settleBeforeShutdown(async () => {
    await pending;
    db.prepare('INSERT INTO checkpoints VALUES (?)').run('last');
  }, () => {
    assert.equal(db.prepare('SELECT id FROM checkpoints').pluck().get(), 'last');
    db.close();
  }, 1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(db.open, true);
  release();
  assert.equal(await shutdown, 'settled');
  assert.equal(db.open, false);
});

test('bounded shutdown never closes SQLite under an unsettled writer', async () => {
  let closed = false;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  assert.equal(await settleBeforeShutdown(() => pending, () => { closed = true; }, 5), 'timeout');
  assert.equal(closed, false);
  release();
});

test('shutdown reports a close failure instead of promising durable settlement', async () => {
  let closed = false;
  await assert.rejects(settleBeforeShutdown(async () => { throw new Error('unknown checkpoint'); }, () => { closed = true; }, 1000), /unknown checkpoint/);
  assert.equal(closed, false);
});
