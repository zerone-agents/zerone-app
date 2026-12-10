import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { CANONICAL_SCHEMA_VERSION } from '../../lib/db/schema-version';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { assertSessionStoreReady, readCutoverState } from '../../lib/session-store/cutover';
import { recordCompactFailure, readSessionEventEntries } from '../../lib/session-store/events';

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

test('upgrades legacy runtime events without losing identities and allows retry-safe compact attempts', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  try {
    db.exec(`CREATE TABLE chat_sessions(id TEXT PRIMARY KEY);
      INSERT INTO chat_sessions VALUES ('app');
      CREATE TABLE session_runtime_events (
        id TEXT PRIMARY KEY, app_session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        generation_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('error','compact-failed')),
        content TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(app_session_id,generation_id,kind)
      )`);
    recordCompactFailure(db, 'app', 'generation', 'legacy failure');
    const original = db.prepare('SELECT * FROM session_runtime_events').get();
    installSessionStoreSchema(db);
    installSessionStoreSchema(db);
    assert.deepEqual(db.prepare('SELECT * FROM session_runtime_events').get(), original);
    const options = { attempt: 1, createdAt: '2026-12-10T00:00:01.000Z' };
    recordCompactFailure(db, 'app', 'generation', 'second failure', options);
    recordCompactFailure(db, 'app', 'generation', 'must not overwrite retry', options);
    const entries = readSessionEventEntries(db, 'app', 'generation');
    assert.equal(entries.length, 2);
    assert.ok(entries.every(entry => entry.kind === 'compact-failed' && entry.generationId === 'generation'));
    const second = entries.find(entry => entry.message.created_at === options.createdAt)!;
    assert.deepEqual(JSON.parse(second.message.content), [{ type: 'compact', phase: 'failed', error: 'second failure' }]);
    assert.deepEqual(second.message.runtimeEventIds, [second.message.id]);
    assert.throws(() => recordCompactFailure(db, 'missing-app', 'generation', 'orphan'), /FOREIGN KEY/);
    db.prepare("DELETE FROM chat_sessions WHERE id='app'").run();
    assert.equal(db.prepare('SELECT count(*) FROM session_runtime_events').pluck().get(), 0);
  } finally { db.close(); }
});

test('runtime event migration rolls back table replacement on failure', t => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  try {
    db.exec(`CREATE TABLE chat_sessions(id TEXT PRIMARY KEY);
      INSERT INTO chat_sessions VALUES ('app');
      CREATE TABLE session_runtime_events (
        id TEXT PRIMARY KEY, app_session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        generation_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('error','compact-failed')),
        content TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(app_session_id,generation_id,kind)
      )`);
    recordCompactFailure(db, 'app', 'generation', 'preserved failure');
    const original = db.prepare('SELECT rowid,* FROM session_runtime_events').all();
    const exec = db.exec;
    const injected = t.mock.method(db, 'exec', function(sql: string) {
      if (sql.includes('CREATE TABLE session_runtime_events_replacement')) {
        exec.call(db, sql.slice(0, sql.indexOf('ALTER TABLE')));
        throw new Error('injected replacement failure');
      }
      return exec.call(db, sql);
    });
    assert.throws(() => installSessionStoreSchema(db), /injected replacement failure/);
    injected.mock.restore();
    assert.deepEqual(db.prepare('SELECT rowid,* FROM session_runtime_events').all(), original);
    assert.equal(db.prepare("SELECT count(*) FROM sqlite_master WHERE name='session_runtime_events_replacement'").pluck().get(), 0);
    installSessionStoreSchema(db);
    assert.deepEqual(db.prepare('SELECT rowid,* FROM session_runtime_events').all(), original);
  } finally { db.close(); }
});

test('same-time compact attempts retain insertion order without duplicating the legacy first attempt', () => {
  const db = new Database(':memory:');
  try {
    initDb(db);
    db.prepare("INSERT INTO chat_sessions(id) VALUES ('app')").run();
    const createdAt = '2026-12-10T00:00:00.000Z';
    recordCompactFailure(db, 'app', 'generation', 'first', { createdAt });
    recordCompactFailure(db, 'app', 'generation', 'duplicate first', { attempt: 0, createdAt });
    recordCompactFailure(db, 'app', 'generation', 'second', { attempt: 1, createdAt });
    recordCompactFailure(db, 'app', 'generation', 'third', { attempt: 2, createdAt });
    const entries = readSessionEventEntries(db, 'app', 'generation');
    assert.deepEqual(entries.map(entry => JSON.parse(entry.message.content)[0].error), ['first', 'second', 'third']);
  } finally { db.close(); }
});
