import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { getSourceId, parseVersion } from '../../lib/sync/v2/state';

test('sync versions retain int64 precision and reject noncanonical inputs', () => {
  assert.equal(parseVersion('1'), BigInt(1));
  assert.equal(parseVersion('9007199254740993'), BigInt('9007199254740993'));
  assert.equal(parseVersion('9223372036854775807'), BigInt('9223372036854775807'));
  for (const value of ['0', '-1', '01', '+1', '1e3', '1.0', ' 1', '1\n', '', '9223372036854775808', 1, BigInt(1), null]) {
    assert.throws(() => parseVersion(value), /version/i);
  }
});

test('source identity survives reopen and installation preserves history without activation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-state-'));
  const path = join(dir, 'state.sqlite');
  let db = new Database(path);
  try {
    initDb(db);
    const source = getSourceId(db);
    assert.match(source, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    db.prepare("INSERT INTO chat_sessions(id,title) VALUES ('old','keep')").run();
    db.close();
    db = new Database(path);
    initDb(db);
    assert.equal(getSourceId(db), source);
    const second = new Database(path);
    try { initDb(second); assert.equal(getSourceId(second), source); }
    finally { second.close(); }
    assert.deepEqual(db.prepare("SELECT title FROM chat_sessions WHERE id='old'").get(), { title: 'keep' });
    assert.deepEqual(db.prepare('SELECT cutover_state FROM sdk_store_control').get(), { cutover_state: 'legacy' });
    assert.deepEqual(db.prepare('SELECT origin FROM cloud_sync_sessions WHERE app_session_id=?').get('old'), { origin: 'pending' });
    assert.deepEqual(db.prepare('SELECT COUNT(*) AS n FROM cloud_sync_bindings').get(), { n: 0 });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('local deletion identity survives chat deletion and SQL rejects invalid versions', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    initDb(db);
    db.prepare("INSERT INTO chat_sessions(id) VALUES ('deleted')").run();
    const insert = db.prepare(`INSERT INTO cloud_sync_sessions
      (app_session_id,source_id,current_version,origin,deleted) VALUES (?,?,?,'native',1)`);
    insert.run('deleted', getSourceId(db), BigInt('9223372036854775807'));
    db.prepare("DELETE FROM chat_sessions WHERE id='deleted'").run();
    assert.deepEqual(db.prepare(`SELECT CAST(current_version AS TEXT) AS version,deleted
      FROM cloud_sync_sessions WHERE app_session_id='deleted'`).get(), {
      version: '9223372036854775807', deleted: 1,
    });
    for (const invalid of [0, -1, 1.5, '9223372036854775808']) {
      assert.throws(() => insert.run('bad', getSourceId(db), invalid), /CHECK/);
    }
    assert.throws(() => insert.run('deleted', getSourceId(db), 1), /UNIQUE/);
  } finally { db.close(); }
});
