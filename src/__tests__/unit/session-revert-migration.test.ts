/**
 * Unit tests for the messages-columns migration step (sdk_message_id column).
 *
 * Run with:
 *   cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/session-revert-migration.test.ts
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { messagesColumns } from '../../lib/db/migrations/steps/messages-columns';

function createMinimalMessagesDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  return db;
}

function columnNames(db: Database.Database, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

describe('messagesColumns migration', () => {
  it('adds sdk_message_id column to a minimal messages table', () => {
    const db = createMinimalMessagesDb();

    assert.equal(columnNames(db, 'messages').includes('sdk_message_id'), false);

    messagesColumns.migrate(db);

    assert.equal(columnNames(db, 'messages').includes('sdk_message_id'), true);

    db.close();
  });

  it('is idempotent — running migrate twice does not error', () => {
    const db = createMinimalMessagesDb();

    messagesColumns.migrate(db);
    assert.doesNotThrow(() => messagesColumns.migrate(db));

    const names = columnNames(db, 'messages');
    const sdkCount = names.filter((n) => n === 'sdk_message_id').length;
    assert.equal(sdkCount, 1, 'sdk_message_id should appear exactly once after double migrate');

    db.close();
  });

  it('preserves sdk_message_id values written before re-migrate', () => {
    const db = createMinimalMessagesDb();

    messagesColumns.migrate(db);
    db.prepare('INSERT INTO messages (id, session_id, role, content, created_at, sdk_message_id) VALUES (?, ?, ?, ?, ?, ?)').run(
      'msg-1',
      'sess-1',
      'user',
      'hello',
      '2026-06-17 00:00:00',
      'sdk-uuid-123',
    );

    messagesColumns.migrate(db);

    const row = db.prepare('SELECT sdk_message_id FROM messages WHERE id = ?').get('msg-1') as { sdk_message_id: string | null };
    assert.equal(row.sdk_message_id, 'sdk-uuid-123');

    db.close();
  });
});
