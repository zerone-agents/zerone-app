import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { CANONICAL_SCHEMA_VERSION } from '../../lib/db/schema-version';
import { closeDb, getDb } from '../../lib/db/connection';
import { activateSessionStore } from '../../lib/session-store/activate';

const OLD_CHAT_SESSIONS = `CREATE TABLE chat_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'New Chat',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  model TEXT NOT NULL DEFAULT '',
  model_selection_id TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  working_directory TEXT NOT NULL DEFAULT '',
  sdk_session_id TEXT NOT NULL DEFAULT '',
  project_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  mode TEXT NOT NULL DEFAULT 'code',
  provider_name TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  sdk_cwd TEXT NOT NULL DEFAULT '',
  runtime_status TEXT NOT NULL DEFAULT 'idle',
  runtime_updated_at TEXT NOT NULL DEFAULT '',
  runtime_error TEXT NOT NULL DEFAULT '',
  permission_profile TEXT NOT NULL DEFAULT 'default',
  agent_id TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  workspace_directory TEXT NOT NULL DEFAULT '',
  is_user_bound INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0
)`;
const OLD_MESSAGES = `CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'error')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sdk_checkpoint_uuid TEXT,
  sdk_session_id TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  token_usage TEXT,
  feedback TEXT,
  sdk_message_id TEXT,
  FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
)`;

function seedOldDb(path: string): void {
  const db = new Database(path);
  try {
    db.pragma('journal_mode = WAL');
    db.exec(`${OLD_CHAT_SESSIONS}; ${OLD_MESSAGES};`);
    db.prepare("INSERT INTO chat_sessions(id,sdk_session_id,title) VALUES ('app-1','sdk-1','Locked upgrade')").run();
    db.prepare("INSERT INTO messages(id,session_id,role,content) VALUES ('m-1','app-1','user','preserve across retry')").run();
    db.pragma('user_version = 1009');
  } finally {
    db.close();
  }
}

function withDataDir<T>(dir: string, fn: () => T): T {
  const previous = process.env.ZERONE_DATA_DIR;
  process.env.ZERONE_DATA_DIR = dir;
  try {
    return fn();
  } finally {
    closeDb();
    if (previous === undefined) delete process.env.ZERONE_DATA_DIR;
    else process.env.ZERONE_DATA_DIR = previous;
  }
}

test('failed getDb releases cached handle so an in-process retry after lock release upgrades and activates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'db-retry-locked-'));
  const dbPath = join(dir, 'zerone.db');
  seedOldDb(dbPath);
  const previous = process.env.ZERONE_DATA_DIR;
  process.env.ZERONE_DATA_DIR = dir;
  let blocker: Database.Database | null = null;
  try {
    blocker = new Database(dbPath);
    blocker.pragma('locking_mode = EXCLUSIVE');
    blocker.exec('BEGIN EXCLUSIVE');
    assert.throws(() => getDb(), /database is locked|SQLITE_BUSY/);

    blocker.exec('ROLLBACK');
    blocker.close();
    blocker = null;

    // Retry the exact same process without calling closeDb in between.
    const db = getDb();
    assert.equal(db.pragma('user_version', { simple: true }), CANONICAL_SCHEMA_VERSION);
    assert.equal(db.prepare('SELECT content FROM messages WHERE id=?').pluck().get('m-1'), 'preserve across retry');
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(), 'legacy');

    const activation = await activateSessionStore(db, {
      backupParent: join(dir, 'backups'),
      legacyRoot: join(dir, 'legacy'),
      assertExclusiveStartup: () => {},
    });
    assert.equal(activation.alreadyActive, false);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(), 'active');
    assert.equal(db.prepare('SELECT content FROM messages WHERE id=?').pluck().get('m-1'), 'preserve across retry');
  } finally {
    if (blocker) {
      try { blocker.exec('ROLLBACK'); } catch { /* ignore */ }
      blocker.close();
    }
    closeDb();
    if (previous === undefined) delete process.env.ZERONE_DATA_DIR;
    else process.env.ZERONE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normal getDb path caches one initialized connection and closeDb allows reopening durable data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'db-normal-'));
  try {
    withDataDir(dir, () => {
      const db = getDb();
      assert.equal(db.pragma('user_version', { simple: true }), CANONICAL_SCHEMA_VERSION);
      assert.equal(getDb(), db, 'successful open remains cached');
      db.prepare("INSERT INTO chat_sessions(id,title) VALUES ('normal','Normal')").run();
      db.prepare("INSERT INTO messages(id,session_id,role,content) VALUES ('normal-m','normal','user','normal message')").run();

      closeDb();
      const reopened = getDb();
      assert.notEqual(reopened, db);
      assert.equal(reopened.prepare('SELECT content FROM messages WHERE id=?').pluck().get('normal-m'), 'normal message');
      closeDb();
    });
  } finally {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  }
});
