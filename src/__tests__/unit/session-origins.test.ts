import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { prepareAppSessionAccess } from '../../lib/session-store/first-access';
import { readSessionOrigin, withSessionWrite } from '../../lib/session-store/origins';

function checkLocalOnly(db: Database.Database) {
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'cloud_sync_*'").all(), []);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
}

test('upgrade retains local sessions and import status without recreating uploads on restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'local-sessions-'));
  const file = join(dir, 'db.sqlite');
  let db = new Database(file);
  try {
    initDb(db);
    checkLocalOnly(db);
    db.exec(`
      DROP TABLE sdk_session_origins;
      PRAGMA user_version=1008;
      INSERT INTO chat_sessions(id,title) VALUES ('app','kept'),('imported','other'),('old','legacy');
      INSERT INTO messages(id,session_id,role,content) VALUES ('m','old','user','history');
      UPDATE sdk_store_control SET cutover_state='active';
      CREATE TABLE cloud_sync_sessions(app_session_id TEXT PRIMARY KEY, origin TEXT, deleted INTEGER);
      INSERT INTO cloud_sync_sessions VALUES ('app','native',0),('imported','imported',0),('gone','native',1);
      CREATE TABLE cloud_sync_targets(id TEXT PRIMARY KEY);
      CREATE TABLE cloud_sync_outbox(target TEXT REFERENCES cloud_sync_targets(id));
      INSERT INTO cloud_sync_targets VALUES ('hub');
      INSERT INTO cloud_sync_outbox VALUES ('hub');
    `);
    for (let i = 0; i < 2; i++) {
      db.close();
      db = new Database(file);
      initDb(db);
      checkLocalOnly(db);
      assert.equal(readSessionOrigin(db, 'app')?.origin, 'native');
      assert.equal(readSessionOrigin(db, 'imported')?.origin, 'imported');
      assert.equal(readSessionOrigin(db, 'old')?.origin, 'pending');
      assert.equal(readSessionOrigin(db, 'gone')?.deleted, true);
      assert.equal(db.prepare("SELECT title FROM chat_sessions WHERE id='app'").pluck().get(), 'kept');
      assert.equal(db.prepare("SELECT content FROM messages WHERE id='m'").pluck().get(), 'history');
      await prepareAppSessionAccess(db, 'app');
    }
  } finally {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('nested origin changes roll back with the local write', () => {
  const db = new Database(':memory:');
  try {
    initDb(db);
    assert.throws(() => withSessionWrite(db, sessions => {
      sessions.create('app', 'native');
      withSessionWrite(db, nested => nested.remove('app'));
      throw new Error('rollback');
    }), /rollback/);
    assert.equal(readSessionOrigin(db, 'app'), undefined);
    const expired = withSessionWrite(db, sessions => sessions);
    assert.throws(() => expired.remove('app'), /inactive/);
    assert.equal(readSessionOrigin(db, 'app'), undefined);
    assert.throws(() => withSessionWrite(db, async () => {}), /synchronous/);
  } finally {
    db.close();
  }
});
