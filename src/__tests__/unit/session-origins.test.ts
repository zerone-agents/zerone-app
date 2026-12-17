import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

for (const scenario of ['normal', 'interrupted', 'stale lock', 'busy']) {
  test(`1008 upgrade retains local history across restarts (${scenario})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'local-sessions-'));
    const file = join(dir, 'db.sqlite');
    let db = new Database(file);
    try {
      db.pragma("journal_mode = WAL");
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
      if (scenario === 'interrupted') {
        db.close();
        const child = spawnSync(process.execPath, ['--require', 'tsx/cjs', '-e', `
          const Database = require('better-sqlite3');
          const { initDb } = require('./src/lib/db/migrations.ts');
          const db = new Database(process.argv[1]);
          const exec = db.exec.bind(db);
          db.exec = sql => {
            const result = exec(sql);
            if (sql.includes('DROP TABLE cloud_sync_sessions') && db.inTransaction) {
              require('node:fs').writeSync(1, 'before commit');
              process.kill(process.pid, 'SIGKILL');
            }
            return result;
          };
          initDb(db);
        `, file], { encoding: 'utf8', timeout: 15000 });
        assert.equal(child.stdout, 'before commit', child.stderr);
        assert.notEqual(child.status, 0);
        db = new Database(file);
        assert.equal(db.pragma('user_version', { simple: true }), 1008);
        assert.equal(db.prepare('SELECT count(*) FROM cloud_sync_sessions').pluck().get(), 3);
        assert.equal(db.prepare('SELECT locked FROM _migration_lock').pluck().get(), 0);
      } else if (scenario === 'stale lock') {
        db.exec('UPDATE _migration_lock SET locked=1');
      } else if (scenario === 'busy') {
        const writer = new Database(file);
        try {
          writer.exec('BEGIN IMMEDIATE');
          db.pragma('busy_timeout = 0');
          assert.throws(() => initDb(db), { code: 'SQLITE_BUSY' });
          assert.equal(db.pragma('user_version', { simple: true }), 1008);
        } finally {
          writer.close();
        }
      }
      for (let i = 0; i < 2; i++) {
        db.close();
        db = new Database(file);
        initDb(db);
        assert.equal(db.pragma('user_version', { simple: true }), 1009);
        assert.equal(db.prepare('SELECT locked FROM _migration_lock').pluck().get(), 0);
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
}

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
