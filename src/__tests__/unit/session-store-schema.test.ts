import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { CANONICAL_SCHEMA_VERSION } from '../../lib/db/schema-version';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { assertSessionStoreReady, readCutoverState } from '../../lib/session-store/cutover';

function fixture() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  installSessionStoreSchema(db);
  return db;
}

function register(db: Database.Database) {
  db.prepare(`INSERT INTO sdk_sessions
    (session_id, app_scope_id, root_session_id, metadata_json, created_at, updated_at)
    VALUES ('s', 'app', 's', '{}', 'now', 'now')`).run();
}

test('registration keeps transcript absent across idempotent schema installation', () => {
  const db = fixture();
  try {
    register(db);
    installSessionStoreSchema(db);
    const row = db.prepare('SELECT current_branch_id, transcript_revision FROM sdk_sessions').get();
    assert.deepEqual(row, { current_branch_id: null, transcript_revision: null });
    assert.equal(readCutoverState(db), 'legacy');
    assert.throws(() => assertSessionStoreReady(db), /not active/);
  } finally { db.close(); }
});

test('transcript pointer and revision must be present together and reference an existing branch', () => {
  const db = fixture();
  try {
    register(db);
    assert.throws(() => db.prepare('UPDATE sdk_sessions SET transcript_revision = 0').run(), /CHECK/);
    assert.throws(() => db.transaction(() => {
      db.prepare("UPDATE sdk_sessions SET transcript_revision = 0, current_branch_id = 'missing'").run();
    })(), /FOREIGN KEY/);
    assert.deepEqual(db.prepare('SELECT transcript_revision FROM sdk_sessions').get(), { transcript_revision: null });
    db.transaction(() => {
      db.prepare("INSERT INTO sdk_branches (session_id, branch_id, created_at) VALUES ('s', 'b', 'now')").run();
      db.prepare("UPDATE sdk_sessions SET transcript_revision = 0, current_branch_id = 'b'").run();
    })();
    assert.equal(db.prepare('SELECT transcript_revision FROM sdk_sessions').pluck().get(), 0);
  } finally { db.close(); }
});

test('failed schema transaction cannot activate storage', () => {
  const db = fixture();
  try {
    assert.throws(() => db.transaction(() => {
      db.prepare("UPDATE sdk_store_control SET cutover_state = 'preparing' WHERE id = 1").run();
      register(db);
      register(db);
    })(), /UNIQUE/);
    assert.equal(readCutoverState(db), 'legacy');
    assert.equal(db.prepare('SELECT count(*) FROM sdk_sessions').pluck().get(), 0);
  } finally { db.close(); }
});

test('deleting an App row cannot erase SDK tombstones and receipts', () => {
  const db = fixture();
  try {
    db.exec('CREATE TABLE chat_sessions (id TEXT PRIMARY KEY)');
    db.prepare("INSERT INTO chat_sessions VALUES ('app')").run();
    register(db);
    db.prepare("UPDATE sdk_sessions SET deleted_at = 'now' WHERE session_id = 's'").run();
    db.prepare(`INSERT INTO sdk_operation_receipts
      (session_id, operation_id, fingerprint, receipt_json, committed_at)
      VALUES ('s', 'op', 'fp', '{}', 1)`).run();
    db.prepare("DELETE FROM chat_sessions WHERE id = 'app'").run();
    assert.equal(db.prepare('SELECT count(*) FROM sdk_operation_receipts').pluck().get(), 1);
    assert.equal(db.prepare('SELECT deleted_at FROM sdk_sessions').pluck().get(), 'now');
  } finally { db.close(); }
});

test('initDb rejects a newer schema before modifying it', () => {
  const db = new Database(':memory:');
  try {
    db.pragma(`user_version = ${CANONICAL_SCHEMA_VERSION + 1}`);
    assert.throws(() => initDb(db), /newer schema/i);
    assert.equal(db.pragma('user_version', { simple: true }), CANONICAL_SCHEMA_VERSION + 1);
    assert.equal(db.prepare("SELECT count(*) FROM sqlite_master WHERE type='table'").pluck().get(), 0);
  } finally { db.close(); }
});
