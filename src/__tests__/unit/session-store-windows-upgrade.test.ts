import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, openSync as realOpenSync, closeSync as realCloseSync, fstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { CANONICAL_SCHEMA_VERSION } from '../../lib/db/schema-version';
import { initDb } from '../../lib/db/migrations';
import { activateSessionStore } from '../../lib/session-store/activate';
import { prepareSessionStoreCutover } from '../../lib/session-store/backup';
import { backupBeforeSessionSchema } from '../../lib/session-store/pre-schema-backup';
import { syncDirectory, syncDirectorySync, type DirectorySyncFs } from '../../lib/session-store/directory-sync';
import { hasBlockingRootLeases, hasBlockingRuntimeLocks } from '../../lib/session-store/runtime-locks';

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
const LOCK_TABLE = `CREATE TABLE session_runtime_locks (
  session_id TEXT PRIMARY KEY,
  lock_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`;
const ROOT_LEASE_TABLE = `CREATE TABLE sdk_root_leases (
  root_session_id TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL DEFAULT 0 CHECK(epoch >= 0),
  owner_id TEXT NOT NULL,
  lease_token TEXT NOT NULL DEFAULT '',
  expires_at_ms INTEGER NOT NULL
)`;

function sha(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function windowsDirSyncFs(): { fs: DirectorySyncFs; calls: { sync: number; open: number } } {
  const calls = { sync: 0, open: 0 };
  const eperm = () => Object.assign(new Error('EPERM: operation not permitted, fsync'), { code: 'EPERM', syscall: 'fsync' });
  return {
    calls,
    fs: {
      openSync: () => { calls.open++; return 42; },
      closeSync: () => {},
      fsyncSync: () => { calls.sync++; throw eperm(); },
      open: async () => { calls.open++; return { sync: async () => { calls.sync++; throw eperm(); }, close: async () => {} }; },
    },
  };
}

function createOldDb(path: string, version: number): Database.Database {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.exec(`${OLD_CHAT_SESSIONS}; ${OLD_MESSAGES}; ${LOCK_TABLE};`);
  db.prepare("INSERT INTO chat_sessions(id,sdk_session_id,title) VALUES ('app-1','sdk-1','Old chat')").run();
  db.prepare("INSERT INTO messages(id,session_id,role,content) VALUES ('m-1','app-1','user','keep old message')").run();
  db.pragma(`user_version = ${version}`);
  return db;
}

function seedLegacy(legacyRoot: string): { transcript: string; todos: string } {
  const folder = join(legacyRoot, 'sdk-1');
  mkdirSync(folder, { recursive: true });
  const transcript = JSON.stringify({ metadata: { id: 'sdk-1' }, messages: [{ id: 'm-1', role: 'user', content: 'keep old message' }] });
  const todos = JSON.stringify([{ content: 'preserve todo', status: 'pending' }]);
  writeFileSync(join(folder, 'transcript.json'), transcript);
  writeFileSync(join(folder, 'todos.json'), todos);
  return { transcript, todos };
}

function findPreSchemaDir(parent: string, version: number): string {
  const matches = readdirSync(parent).filter(name => name.startsWith(`pre-schema-${version}-`) && readdirSync(join(parent, name)).includes('pre-schema-manifest.json'));
  assert.equal(matches.length, 1, 'exactly one complete pre-schema manifest after retry');
  return join(parent, matches[0]);
}

test('directory sync skips win32 directory fsync but never swallows POSIX fsync errors', async () => {
  const win = windowsDirSyncFs();
  syncDirectorySync('C:\\Users\\Example User\\backups', { platform: 'win32', fs: win.fs });
  await syncDirectory('C:\\Users\\Example User\\backups', { platform: 'win32', fs: win.fs });
  assert.deepEqual(win.calls, { sync: 0, open: 0 });

  let closedSync = false;
  let closedAsync = false;
  assert.throws(() => syncDirectorySync('/tmp/backup', {
    platform: 'darwin',
    fs: {
      openSync: () => 7,
      fsyncSync: () => { throw Object.assign(new Error('posix fsync failure'), { code: 'EIO' }); },
      closeSync: (fd) => { assert.equal(fd, 7); closedSync = true; },
    },
  }), /posix fsync failure/);
  assert.equal(closedSync, true);

  await assert.rejects(syncDirectory('/tmp/backup', {
    platform: 'linux',
    fs: {
      open: async () => ({
        sync: async () => { throw Object.assign(new Error('linux fsync failure'), { code: 'EIO' }); },
        close: async () => { closedAsync = true; },
      }),
    },
  }), /linux fsync failure/);
  assert.equal(closedAsync, true);
});

for (const version of [1000, 1009]) {
  test(`upgrades legacy layout user_version=${version} under Windows directory-fsync EPERM and preserves data/backups`, async () => {
    const dir = mkdtempSync(join(tmpdir(), `win-upgrade-${version}-`));
    const legacyRoot = join(dir, '.agents', 'sessions');
    const original = seedLegacy(legacyRoot);
    const db = createOldDb(join(dir, 'zerone.db'), version);
    const win = windowsDirSyncFs();
    try {
      initDb(db, { legacyRoot, directorySync: { platform: 'win32', fs: win.fs } });
      assert.equal(db.pragma('user_version', { simple: true }), CANONICAL_SCHEMA_VERSION);
      assert.equal(db.prepare('SELECT content FROM messages WHERE id=?').pluck().get('m-1'), 'keep old message');
      assert.equal(readFileSync(join(legacyRoot, 'sdk-1', 'transcript.json'), 'utf8'), original.transcript);

      const preDir = findPreSchemaDir(join(dir, 'backups'), version);
      const manifest = JSON.parse(readFileSync(join(preDir, 'pre-schema-manifest.json'), 'utf8')) as { schemaVersion: number; databaseSha256: string; files: Array<{ name: string; sha256: string | null }> };
      assert.equal(manifest.schemaVersion, version);
      assert.equal(manifest.databaseSha256, sha(readFileSync(join(preDir, 'database.sqlite'))));
      assert.equal(manifest.files.find(file => file.name === 'transcript.json')?.sha256, sha(original.transcript));
      assert.equal(manifest.files.find(file => file.name === 'todos.json')?.sha256, sha(original.todos));
      assert.equal(readFileSync(join(preDir, 'legacy', 'sdk-1', 'transcript.json'), 'utf8'), original.transcript);
      const archived = new Database(join(preDir, 'database.sqlite'), { readonly: true });
      try {
        assert.equal(archived.pragma('user_version', { simple: true }), version);
        assert.equal(archived.prepare('SELECT content FROM messages').pluck().get(), 'keep old message');
      } finally { archived.close(); }

      const activation = await activateSessionStore(db, {
        backupParent: join(dir, 'backups'),
        legacyRoot,
        assertExclusiveStartup: () => {},
        directorySync: { platform: 'win32', fs: win.fs },
      });
      assert.equal(activation.alreadyActive, false);
      assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(), 'active');
      assert.equal(db.prepare('SELECT content FROM messages WHERE id=?').pluck().get('m-1'), 'keep old message');
      assert.deepEqual(win.calls, { sync: 0, open: 0 }, 'no directory handle was opened or fsynced on win32');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('pre-schema backup failure rolls back schema/data and next launch safely ignores partial directories', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pre-schema-retry-'));
  const legacyRoot = join(dir, 'legacy');
  seedLegacy(legacyRoot);
  const db = createOldDb(join(dir, 'zerone.db'), 1000);
  const win = windowsDirSyncFs();
  try {
    const fds = new Set<number>();
    const flakyFs: DirectorySyncFs = {
      openSync: (path, flags) => { const fd = realOpenSync(path, flags); fds.add(fd); assert.equal(fstatSync(fd).isDirectory(), true); return fd; },
      closeSync: (fd) => { fds.delete(fd); realCloseSync(fd); },
      fsyncSync: (fd) => { assert.ok(fds.has(fd)); throw Object.assign(new Error('injected directory sync interruption'), { code: 'EIO' }); },
    };
    assert.throws(() => initDb(db, { legacyRoot, directorySync: { platform: 'linux', fs: flakyFs } }), /injected directory sync interruption/);
    assert.equal(db.pragma('user_version', { simple: true }), 1000, 'failed pre-schema backup leaves original user_version');
    assert.equal(db.prepare('SELECT content FROM messages').pluck().get(), 'keep old message');
    assert.equal(fds.size, 0, 'failed directory handles closed');
    assert.ok(readdirSync(join(dir, 'backups')).some(name => name.startsWith('pre-schema-1000-')), 'incomplete directory retained without replacing source');

    initDb(db, { legacyRoot, directorySync: { platform: 'win32', fs: win.fs } });
    assert.equal(db.pragma('user_version', { simple: true }), CANONICAL_SCHEMA_VERSION);
    assert.equal(db.prepare('SELECT content FROM messages').pluck().get(), 'keep old message');
    const complete = findPreSchemaDir(join(dir, 'backups'), 1000);
    assert.ok(readdirSync(join(dir, 'backups')).filter(name => name.startsWith('pre-schema-1000-')).length >= 2, 'retry created fresh directory beside partial one');
    assert.ok(readdirSync(complete).includes('database.sqlite'));
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('activation failure leaves preparing/data intact and Windows retry succeeds over leftover backups', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'activate-retry-'));
  const legacyRoot = join(dir, 'legacy');
  const original = seedLegacy(legacyRoot);
  const db = new Database(join(dir, 'zerone.db'));
  initDb(db);
  const win = windowsDirSyncFs();
  try {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app-1','sdk-1'); INSERT INTO messages(id,session_id,role,content) VALUES ('m-1','app-1','user','durable before activation')");
    await assert.rejects(activateSessionStore(db, {
      backupParent: join(dir, 'backups'),
      legacyRoot,
      assertExclusiveStartup: () => {},
      directorySync: {
        platform: 'linux',
        fs: {
          open: async () => ({
            sync: async () => { throw Object.assign(new Error('simulated transient backup flush failure'), { code: 'EIO' }); },
            close: async () => {},
          }),
        },
      },
    }), /simulated transient backup flush failure/);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(), 'preparing');
    assert.equal(db.prepare('SELECT content FROM messages').pluck().get(), 'durable before activation');
    assert.ok(readdirSync(join(dir, 'backups')).some(name => name.startsWith('session-store-')), 'incomplete cutover backup left behind');

    const retried = await activateSessionStore(db, {
      backupParent: join(dir, 'backups'),
      legacyRoot,
      assertExclusiveStartup: () => {},
      directorySync: { platform: 'win32', fs: win.fs },
    });
    assert.equal(retried.alreadyActive, false);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(), 'active');
    assert.equal(db.prepare('SELECT content FROM messages').pluck().get(), 'durable before activation');
    assert.equal(readFileSync(join(legacyRoot, 'sdk-1', 'transcript.json'), 'utf8'), original.transcript);
    assert.deepEqual(win.calls, { sync: 0, open: 0 });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('provably dead old-process locks/leases do not block upgrade, while live or unknown writers stay fail-closed', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dead-lock-upgrade-'));
  const legacyRoot = join(dir, 'legacy');
  const db = createOldDb(join(dir, 'zerone.db'), 1009);
  const deadPid = 98_765_432;
  t.mock.method(process, 'kill', ((pid: number) => {
    if (pid === deadPid) throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    return true;
  }) as typeof process.kill);
  const future = '2999-01-01 00:00:00';
  try {
    db.prepare('INSERT INTO session_runtime_locks(session_id,lock_id,owner,expires_at) VALUES (?,?,?,?)').run('app-1', 'stale', `process:${deadPid}:chat-${deadPid}`, future);
    assert.equal(hasBlockingRuntimeLocks(db), false);
    db.exec(`${ROOT_LEASE_TABLE}; INSERT INTO sdk_root_leases(root_session_id,owner_id,expires_at_ms) VALUES ('sdk-1','process:${deadPid}:old-lease',4102444800000)`);
    assert.equal(hasBlockingRootLeases(db), false);
    db.prepare("UPDATE sdk_root_leases SET owner_id=?").run(`process:${process.pid}:lease`);
    assert.equal(hasBlockingRootLeases(db), true, 'live root lease still blocks');

    const win = windowsDirSyncFs();
    initDb(db, { legacyRoot, directorySync: { platform: 'win32', fs: win.fs } });
    assert.equal(db.pragma('user_version', { simple: true }), CANONICAL_SCHEMA_VERSION);
    // Cleanup from startup reconciliation is not needed for quiescence; old rows did not mutate the backup.
    db.prepare('DELETE FROM session_runtime_locks').run();
    db.prepare('DELETE FROM sdk_root_leases').run();

    db.prepare("INSERT INTO sdk_root_leases(root_session_id,epoch,owner_id,lease_token,expires_at_ms) VALUES ('sdk-1',0,?,'token',4102444800000)").run(`process:${process.pid}:lease`);
    assert.equal(hasBlockingRootLeases(db), true, 'live root lease still blocks');
    assert.throws(() => prepareSessionStoreCutover(db), /settled writers/);
    db.prepare('DELETE FROM sdk_root_leases').run();

    db.prepare('INSERT INTO session_runtime_locks(session_id,lock_id,owner,expires_at) VALUES (?,?,?,?)').run('app-1', 'live', `process:${process.pid}:chat`, future);
    assert.equal(hasBlockingRuntimeLocks(db), true, 'lock of a live process still blocks');
    assert.throws(() => prepareSessionStoreCutover(db), /settled writers/);
    db.prepare('UPDATE session_runtime_locks SET owner=?').run('legacy-unknown-owner');
    assert.equal(hasBlockingRuntimeLocks(db), true, 'unrecognized owner format stays fail-closed');
    assert.throws(() => backupBeforeSessionSchema(db, CANONICAL_SCHEMA_VERSION + 1, { legacyRoot }), /Close running writers/);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(), 'legacy');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
