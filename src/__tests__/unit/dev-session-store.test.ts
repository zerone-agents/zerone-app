import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { readCutoverState } from '../../lib/session-store/cutover';
import { readAppHistory } from '../../lib/session-store/app-history';
import { closeDb, getDb } from '../../lib/db/connection';
import { createSession } from '../../lib/db/sessions';
import { appendAppMessage } from '../../lib/session-store/app-operations';

function run(root: string) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/init-dev-session-store.ts'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ZERONE_DATA_DIR: join(root, 'data'), ZERONE_DEV_PROFILE: join(root, 'profile') },
    encoding: 'utf8',
  });
}

test('isolated dev startup initializes once and preserves the new session', async t => {
  const root = mkdtempSync(join(tmpdir(), 'zerone-dev-store-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = run(root);
  assert.equal(first.status, 0, first.stderr);
  const previous = process.env.ZERONE_DATA_DIR;
  process.env.ZERONE_DATA_DIR = join(root, 'data');
  try {
    assert.equal(readCutoverState(getDb()), 'active');
    const { id } = createSession('dev', '', '', root);
    assert.deepEqual((await readAppHistory(getDb(), id, {}))?.messages, []);
    await appendAppMessage(id, 'user', 'hello');
    closeDb();
    const second = run(root);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(getDb().prepare('SELECT count(*) FROM sdk_activation_receipt').pluck().get(), 1);
    assert.equal((await readAppHistory(getDb(), id, {}))?.messages[0]?.content, 'hello');
  } finally {
    closeDb();
    if (previous === undefined) delete process.env.ZERONE_DATA_DIR;
    else process.env.ZERONE_DATA_DIR = previous;
  }
});

test('isolated dev startup refuses to migrate an existing legacy database', t => {
  const root = mkdtempSync(join(tmpdir(), 'zerone-dev-store-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  const db = new Database(join(root, 'data', 'zerone.db'));
  try {
    initDb(db);
    const result = run(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Development SessionStore is inactive/);
    assert.equal(readCutoverState(db), 'legacy');
  } finally { db.close(); }
});
