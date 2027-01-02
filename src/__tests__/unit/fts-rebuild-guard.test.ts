import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { abortFtsRebuild, ensureFtsIntegrity, initDb } from '../../lib/db/migrations';

interface StateRow {
  status: string;
  processed: number;
  total: number;
  cursor_rowid: number;
  owner_pid: number | null;
  lease_token: string | null;
  lease_expires_at: number | null;
  error: string | null;
}

function withTempDb(fn: (dbPath: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'zerone-fts-guard-'));
  const dbPath = join(dir, 'zerone.db');
  return Promise.resolve()
    .then(() => fn(dbPath))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

function openInitializedDb(dbPath: string): Database.Database {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  initDb(db);
  return db;
}

function readState(db: Database.Database): StateRow {
  return db.prepare(`
    SELECT status, processed, total, cursor_rowid, owner_pid, lease_token, lease_expires_at, error
    FROM search_index_state
    WHERE name = 'session_messages'
  `).get() as StateRow;
}

async function waitForStatus(db: Database.Database, expected: string, timeoutMs = 5_000): Promise<StateRow> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = readState(db);
    if (state.status === expected) return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const last = readState(db);
  throw new Error(`Timed out waiting for FTS state '${expected}', got '${last.status}' (error=${last.error})`);
}

function seedSession(db: Database.Database, sessionId = 's-1'): void {
  db.prepare("INSERT OR IGNORE INTO chat_sessions (id, title) VALUES (?, 'FTS Test')").run(sessionId);
}

function insertMessage(
  db: Database.Database,
  id: string,
  content: string,
  sessionId = 's-1',
  role = 'user',
): void {
  db.prepare(
    'INSERT INTO messages (id, session_id, role, content) VALUES (?, ?, ?, ?)',
  ).run(id, sessionId, role, content);
}

function searchMessageIds(db: Database.Database, query: string): string[] {
  const rows = db.prepare(
    'SELECT message_id FROM message_texts WHERE message_texts MATCH ?',
  ).all(query) as Array<{ message_id: string }>;
  return rows.map((row) => row.message_id);
}

describe('FTS integrity empty-text handling and single-flight rebuild guard', () => {
  it('does not loop rebuilds on restart when messages contain empty clean_text rows', async () => {
    await withTempDb(async (dbPath) => {
      const db = openInitializedDb(dbPath);
      try {
        seedSession(db);
        insertMessage(db, 'm-1', 'Hello alpha world');
        insertMessage(db, 'm-2', JSON.stringify([{ type: 'tool_use', name: 'Read', input: {} }]));
        insertMessage(db, 'm-3', 'Second beta message');
        insertMessage(db, 'm-4', '<!-- comment only -->');

        const started = ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0, batchSize: 2 });
        assert.equal(started, true);

        const state = await waitForStatus(db, 'ready');
        assert.equal(state.processed, 4);
        assert.equal(state.total, 4);
        assert.equal(state.owner_pid, null);
        assert.equal(state.lease_token, null);
        assert.equal(state.lease_expires_at, null);

        const ftsCount = (db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt;
        assert.equal(ftsCount, 2);

        assert.deepEqual(searchMessageIds(db, 'beta'), ['m-3']);

        // Messages table must remain completely intact.
        const msgCount = (db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as { cnt: number }).cnt;
        assert.equal(msgCount, 4);

        // Simulate restart: reopening and checking integrity must NOT schedule another rebuild.
        abortFtsRebuild(db);
        db.close();
        const reopened = openInitializedDb(dbPath);
        try {
          const restarted = ensureFtsIntegrity(reopened, { initialDelayMs: 0, batchDelayMs: 0 });
          assert.equal(restarted, false);
          assert.equal(readState(reopened).status, 'ready');
          const ftsCountAfter = (reopened.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt;
          assert.equal(ftsCountAfter, 2);
        } finally {
          abortFtsRebuild(reopened);
          reopened.close();
        }
      } finally {
        if (db.open) {
          abortFtsRebuild(db);
          db.close();
        }
      }
    });
  });

  it('does not loop rebuilds on restart when every message has empty clean_text', async () => {
    await withTempDb(async (dbPath) => {
      const db = openInitializedDb(dbPath);
      try {
        seedSession(db);
        insertMessage(db, 'empty-1', JSON.stringify([{ type: 'tool_use', name: 'Read', input: {} }]));
        insertMessage(db, 'empty-2', '   ');

        assert.equal(ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        const state = await waitForStatus(db, 'ready');
        assert.equal(state.total, 2);
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 0);

        // Restart must not schedule rebuild again for the same empty-only dataset.
        assert.equal(ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 }), false);
        assert.equal(readState(db).status, 'ready');
      } finally {
        abortFtsRebuild(db);
        db.close();
      }
    });
  });

  it('self-heals when a single non-empty index row is missing while state is ready', async () => {
    await withTempDb(async (dbPath) => {
      const db = openInitializedDb(dbPath);
      try {
        seedSession(db);
        const contentOne = 'Alpha unique keyword zqone';
        const contentTwo = 'Beta unique keyword zqtwo';
        const contentEmpty = JSON.stringify([{ type: 'tool_use', name: 'Read', input: {} }]);
        insertMessage(db, 'm-1', contentOne);
        insertMessage(db, 'm-2', contentTwo);
        insertMessage(db, 'm-3', contentEmpty);

        assert.equal(ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        const initialState = await waitForStatus(db, 'ready');
        assert.equal(initialState.total, 3);
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 2);

        const beforeMessages = db.prepare('SELECT id, content FROM messages ORDER BY id').all();

        // Remove only one non-empty message index row; keep messages, ready status, and version metadata.
        db.prepare('DELETE FROM message_texts WHERE message_id = ?').run('m-1');
        assert.equal(readState(db).status, 'ready');
        assert.equal(readState(db).total, 3);
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 1);

        // Simulate restart: initDb() automatically detects the missing non-empty row and schedules self-healing.
        abortFtsRebuild(db);
        db.close();
        const reopened = openInitializedDb(dbPath);
        try {
          assert.equal(readState(reopened).status, 'building');
          // Single-flight guard prevents a second concurrent rebuild from re-entering.
          assert.equal(ensureFtsIntegrity(reopened, { initialDelayMs: 0, batchDelayMs: 0 }), false);
          await waitForStatus(reopened, 'ready');

          assert.deepEqual(searchMessageIds(reopened, 'zqone'), ['m-1']);
          assert.deepEqual(searchMessageIds(reopened, 'zqtwo'), ['m-2']);
          assert.equal((reopened.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 2);

          // Original messages must remain untouched.
          const afterMessages = reopened.prepare('SELECT id, content FROM messages ORDER BY id').all();
          assert.deepEqual(afterMessages, beforeMessages);

          // Next healthy restart must NOT trigger another rebuild.
          abortFtsRebuild(reopened);
          reopened.close();
          const restarted = openInitializedDb(dbPath);
          try {
            assert.equal(readState(restarted).status, 'ready');
            assert.equal(ensureFtsIntegrity(restarted, { initialDelayMs: 0, batchDelayMs: 0 }), false);
            assert.equal(readState(restarted).status, 'ready');
          } finally {
            abortFtsRebuild(restarted);
            restarted.close();
          }
        } finally {
          if (reopened.open) {
            abortFtsRebuild(reopened);
            reopened.close();
          }
        }
      } finally {
        if (db.open) {
          abortFtsRebuild(db);
          db.close();
        }
      }
    });
  });

  it('self-heals when ready state total matches msgCount but index has zero rows', async () => {
    await withTempDb(async (dbPath) => {
      const db = openInitializedDb(dbPath);
      try {
        seedSession(db);
        insertMessage(db, 'm-1', 'Zero index keyword one');
        insertMessage(db, 'm-2', 'Zero index keyword two');
        insertMessage(db, 'm-3', 'Zero index keyword three');

        assert.equal(ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        await waitForStatus(db, 'ready');
        assert.equal(readState(db).total, 3);
        const beforeMessages = db.prepare('SELECT id, content FROM messages ORDER BY id').all();

        // Wipe FTS rows while leaving ready status, matching total, and version intact.
        db.exec('DELETE FROM message_texts');
        assert.equal(readState(db).status, 'ready');
        assert.equal(readState(db).total, 3);
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 0);

        const healed = ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 });
        assert.equal(healed, true);
        await waitForStatus(db, 'ready');

        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 3);
        assert.deepEqual(db.prepare('SELECT id, content FROM messages ORDER BY id').all(), beforeMessages);
        assert.equal(ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 }), false);
      } finally {
        abortFtsRebuild(db);
        db.close();
      }
    });
  });

  it('still self-heals duplicate FTS rows, balanced duplicate+missing rows, and NULL clean_text rows', async () => {
    await withTempDb(async (dbPath) => {
      const db = openInitializedDb(dbPath);
      try {
        seedSession(db);
        insertMessage(db, 'm-1', 'Unique text one');
        insertMessage(db, 'm-2', 'Unique text two');

        // Inject duplicate rows so ftsCount > msgCount.
        const insertFts = db.prepare(
          'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)',
        );
        insertFts.run('m-1', 'Unique text one', 's-1', 'user', '2026-01-01 00:00:00');
        insertFts.run('m-1', 'Unique text one', 's-1', 'user', '2026-01-01 00:00:00');
        insertFts.run('m-2', 'Unique text two', 's-1', 'user', '2026-01-01 00:00:00');

        assert.equal(ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        await waitForStatus(db, 'ready');
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 2);

        // Inject a duplicate m-1 and delete m-2 so ftsCount === msgCount but m-2 is missing.
        db.prepare('DELETE FROM message_texts WHERE message_id = ?').run('m-2');
        insertFts.run('m-1', 'Unique text one', 's-1', 'user', '2026-01-01 00:00:00');
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 2);

        assert.equal(ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        await waitForStatus(db, 'ready');
        assert.deepEqual(searchMessageIds(db, 'two'), ['m-2']);

        // Inject a corrupt NULL clean_text row.
        db.prepare('DELETE FROM message_texts WHERE message_id = ?').run('m-2');
        insertFts.run('m-2', null, 's-1', 'user', '2026-01-01 00:00:00');

        assert.equal(ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        await waitForStatus(db, 'ready');
        const nullCount = (db.prepare('SELECT COUNT(*) AS cnt FROM message_texts WHERE clean_text IS NULL').get() as { cnt: number }).cnt;
        assert.equal(nullCount, 0);
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 2);
      } finally {
        abortFtsRebuild(db);
        db.close();
      }
    });
  });

  it('guards concurrent ensureFtsIntegrity calls with single-flight protection', async () => {
    await withTempDb(async (dbPath) => {
      const db1 = openInitializedDb(dbPath);
      const db2 = new Database(dbPath);
      db2.pragma('journal_mode = WAL');
      db2.pragma('busy_timeout = 5000');
      try {
        seedSession(db1);
        for (let i = 0; i < 25; i += 1) {
          insertMessage(db1, `m-${i}`, `Searchable payload number ${i}`);
        }

        const first = ensureFtsIntegrity(db1, { initialDelayMs: 20, batchDelayMs: 5, batchSize: 5 });
        const secondSameHandle = ensureFtsIntegrity(db1, { initialDelayMs: 0, batchDelayMs: 0, batchSize: 5 });
        const thirdOtherHandle = ensureFtsIntegrity(db2, { initialDelayMs: 0, batchDelayMs: 0, batchSize: 5 });

        assert.equal(first, true);
        assert.equal(secondSameHandle, false);
        assert.equal(thirdOtherHandle, false);

        const state = await waitForStatus(db1, 'ready');
        assert.equal(state.error, null);
        const ftsCount = (db1.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt;
        assert.equal(ftsCount, 25);
      } finally {
        abortFtsRebuild(db1);
        abortFtsRebuild(db2);
        db2.close();
        db1.close();
      }
    });
  });

  it('recovers cleanly from stale building state and discards duplicate temp table rows', async () => {
    await withTempDb(async (dbPath) => {
      const db = openInitializedDb(dbPath);
      try {
        seedSession(db);
        insertMessage(db, 'm-1', 'Recovered entry one');
        insertMessage(db, 'm-2', 'Recovered entry two');
        insertMessage(db, 'm-3', JSON.stringify([{ type: 'tool_use', name: 'Bash', input: {} }]));

        // Simulate a crashed process that left an expired lease and duplicate temp rows.
        db.exec(`
          DROP TABLE IF EXISTS message_texts_rebuild;
          CREATE VIRTUAL TABLE message_texts_rebuild USING fts5(
            message_id UNINDEXED,
            clean_text,
            session_id UNINDEXED,
            role UNINDEXED,
            created_at UNINDEXED,
            tokenize='unicode61'
          );
          INSERT INTO message_texts_rebuild VALUES ('m-1', 'Stale dup', 's-1', 'user', '2026-01-01 00:00:00');
          INSERT INTO message_texts_rebuild VALUES ('m-1', 'Stale dup', 's-1', 'user', '2026-01-01 00:00:00');
        `);
        db.prepare(`
          UPDATE search_index_state
          SET status = 'building',
              processed = 2,
              total = 3,
              cursor_rowid = 2,
              owner_pid = 999999,
              lease_token = 'crashed-token',
              lease_expires_at = ?,
              updated_at = datetime('now')
          WHERE name = 'session_messages'
        `).run(Date.now() - 10_000);

        const started = ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 });
        assert.equal(started, true);

        const state = await waitForStatus(db, 'ready');
        assert.equal(state.error, null);
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 2);
        assert.deepEqual(searchMessageIds(db, 'Recovered').sort(), ['m-1', 'm-2']);
      } finally {
        abortFtsRebuild(db);
        db.close();
      }
    });
  });

  it('respects an active non-expired building lease held by a live process', async () => {
    await withTempDb(async (dbPath) => {
      const db = openInitializedDb(dbPath);
      try {
        seedSession(db);
        insertMessage(db, 'm-1', 'Locked by another process');
        db.prepare(`
          UPDATE search_index_state
          SET status = 'building',
              processed = 0,
              total = 1,
              cursor_rowid = 0,
              owner_pid = ?,
              lease_token = 'other-live-owner',
              lease_expires_at = ?,
              updated_at = datetime('now')
          WHERE name = 'session_messages'
        `).run(process.pid, Date.now() + 60_000);

        const started = ensureFtsIntegrity(db, { initialDelayMs: 0, batchDelayMs: 0 });
        assert.equal(started, false);
        assert.equal(readState(db).lease_token, 'other-live-owner');
      } finally {
        abortFtsRebuild(db);
        db.close();
      }
    });
  });

  it('retries with backoff on transient SQLITE_BUSY during rebuild', async () => {
    await withTempDb(async (dbPath) => {
      const db = openInitializedDb(dbPath);
      const blocker = new Database(dbPath);
      try {
        seedSession(db);
        insertMessage(db, 'm-1', 'Busy retry payload');
        blocker.pragma('busy_timeout = 50');
        db.pragma('busy_timeout = 50');

        const started = ensureFtsIntegrity(db, {
          initialDelayMs: 25,
          batchDelayMs: 0,
          maxBusyRetries: 6,
        });
        assert.equal(started, true);

        // Hold lock right after claim so the first background batch hits SQLITE_BUSY, then release.
        blocker.exec('BEGIN IMMEDIATE');
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.equal(readState(db).status, 'building');
        blocker.exec('ROLLBACK');

        const state = await waitForStatus(db, 'ready', 5_000);
        assert.equal(state.error, null);
        assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 1);
      } finally {
        try { blocker.exec('ROLLBACK'); } catch { /* ignore */ }
        blocker.close();
        abortFtsRebuild(db);
        db.close();
      }
    });
  });

  it('does not hold a write lock during coverage scan and skips rebuild when concurrently resolved', async () => {
    await withTempDb(async (dbPath) => {
      const db1 = openInitializedDb(dbPath);
      const db2 = new Database(dbPath);
      db2.pragma('journal_mode = WAL');
      db2.pragma('busy_timeout = 0');
      try {
        seedSession(db1);
        insertMessage(db1, 'm-1', 'Concurrent resolve one');
        insertMessage(db1, 'm-2', 'Concurrent resolve two');
        assert.equal(ensureFtsIntegrity(db1, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        await waitForStatus(db1, 'ready');

        // Delete m-1 from FTS so db1's read-only coverage scan flags it as missing.
        db1.prepare('DELETE FROM message_texts WHERE message_id = ?').run('m-1');

        let writerSucceeded = false;
        const started = ensureFtsIntegrity(db1, {
          initialDelayMs: 0,
          batchDelayMs: 0,
          onBeforeClaim: () => {
            // If db1 held BEGIN IMMEDIATE during coverage scan, busy_timeout=0 would throw SQLITE_BUSY.
            db2.exec('BEGIN IMMEDIATE');
            db2.prepare(
              'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)',
            ).run('m-1', 'Concurrent resolve one', 's-1', 'user', '2026-01-01 00:00:00');
            db2.exec('COMMIT');
            writerSucceeded = true;
          },
        });

        assert.equal(writerSucceeded, true);
        assert.equal(started, false);
        assert.equal(readState(db1).status, 'ready');
        assert.deepEqual(searchMessageIds(db1, 'one'), ['m-1']);
      } finally {
        try { db2.exec('ROLLBACK'); } catch { /* ignore */ }
        db2.close();
        abortFtsRebuild(db1);
        db1.close();
      }
    });
  });

  it('respects a live lease acquired by another connection between scan and claim', async () => {
    await withTempDb(async (dbPath) => {
      const db1 = openInitializedDb(dbPath);
      const db2 = new Database(dbPath);
      db2.pragma('journal_mode = WAL');
      db2.pragma('busy_timeout = 0');
      try {
        seedSession(db1);
        insertMessage(db1, 'm-1', 'Lease race payload');
        assert.equal(ensureFtsIntegrity(db1, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        await waitForStatus(db1, 'ready');

        db1.prepare('DELETE FROM message_texts WHERE message_id = ?').run('m-1');

        const started = ensureFtsIntegrity(db1, {
          initialDelayMs: 0,
          batchDelayMs: 0,
          onBeforeClaim: () => {
            db2.exec('BEGIN IMMEDIATE');
            db2.prepare(`
              UPDATE search_index_state
              SET status = 'building',
                  owner_pid = ?,
                  lease_token = 'concurrent-live-owner',
                  lease_expires_at = ?,
                  updated_at = datetime('now')
              WHERE name = 'session_messages'
            `).run(process.pid, Date.now() + 60_000);
            db2.exec('COMMIT');
          },
        });

        assert.equal(started, false);
        assert.equal(readState(db1).lease_token, 'concurrent-live-owner');
        assert.equal(readState(db1).status, 'building');
      } finally {
        try { db2.exec('ROLLBACK'); } catch { /* ignore */ }
        db2.close();
        abortFtsRebuild(db1);
        db1.close();
      }
    });
  });

  it('rescans within the same call when only the first missing row is concurrently resolved', async () => {
    await withTempDb(async (dbPath) => {
      const db1 = openInitializedDb(dbPath);
      const db2 = new Database(dbPath);
      db2.pragma('journal_mode = WAL');
      db2.pragma('busy_timeout = 0');
      try {
        seedSession(db1);
        insertMessage(db1, 'x', '   ');
        insertMessage(db1, 'y', 'Healthy message keyword ykw');
        insertMessage(db1, 'a', 'Concurrent message keyword akw');
        insertMessage(db1, 'z', 'Missing message keyword zkw');
        assert.equal(ensureFtsIntegrity(db1, { initialDelayMs: 0, batchDelayMs: 0 }), true);
        await waitForStatus(db1, 'ready');

        // Remove both 'a' and 'z' from FTS while keeping ready state and version metadata.
        db1.prepare("DELETE FROM message_texts WHERE message_id IN ('a', 'z')").run();
        assert.equal(readState(db1).status, 'ready');

        const attempts: number[] = [];
        const started = ensureFtsIntegrity(db1, {
          initialDelayMs: 0,
          batchDelayMs: 0,
          onBeforeClaim: (attempt) => {
            attempts.push(attempt);
            if (attempt === 0) {
              // Concurrent writer only indexes 'a' (the first unindexed row in id order), leaving 'z' missing.
              db2.exec('BEGIN IMMEDIATE');
              db2.prepare(
                'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)',
              ).run('a', 'Concurrent message keyword akw', 's-1', 'user', '2026-01-01 00:00:00');
              db2.exec('COMMIT');
            }
          },
        });

        assert.equal(started, true);
        assert.deepEqual(attempts, [0, 1]);
        await waitForStatus(db1, 'ready');
        assert.deepEqual(searchMessageIds(db1, 'akw'), ['a']);
        assert.deepEqual(searchMessageIds(db1, 'ykw'), ['y']);
        assert.deepEqual(searchMessageIds(db1, 'zkw'), ['z']);
        assert.equal((db1.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt, 3);
        assert.equal(ensureFtsIntegrity(db1, { initialDelayMs: 0, batchDelayMs: 0 }), false);
      } finally {
        try { db2.exec('ROLLBACK'); } catch { /* ignore */ }
        db2.close();
        abortFtsRebuild(db1);
        db1.close();
      }
    });
  });
});
