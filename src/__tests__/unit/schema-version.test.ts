/**
 * Tests for schema version (PRAGMA user_version) helpers.
 *
 * Run with: npm run test:unit
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import {
  CANONICAL_SCHEMA_VERSION,
  getSchemaVersion,
  setSchemaVersion,
} from '../../lib/db/schema-version';
import { initDb } from '../../lib/db/migrations';

describe('schema-version', () => {
  it('reads the default user_version of 0 on a fresh database', () => {
    const db = new Database(':memory:');
    assert.equal(getSchemaVersion(db), 0);
    db.close();
  });

  it('writes and reads back the canonical schema version', () => {
    const db = new Database(':memory:');
    setSchemaVersion(db, CANONICAL_SCHEMA_VERSION);
    assert.equal(getSchemaVersion(db), CANONICAL_SCHEMA_VERSION);
    db.close();
  });

  it('is idempotent when setting the same version twice', () => {
    const db = new Database(':memory:');
    setSchemaVersion(db, 800);
    setSchemaVersion(db, 800);
    assert.equal(getSchemaVersion(db), 800);
    db.close();
  });
});

describe('initDb schema stamp', () => {
  it('stamps the canonical schema version after a successful init', () => {
    const db = new Database(':memory:');
    initDb(db);
    assert.equal(getSchemaVersion(db), CANONICAL_SCHEMA_VERSION);
    db.close();
  });

  it('removes the legacy additional-directories column', () => {
    const db = new Database(':memory:');
    initDb(db);
    db.exec("ALTER TABLE chat_sessions ADD COLUMN extra_directories TEXT NOT NULL DEFAULT '[]'");

    initDb(db);

    const columns = db.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{ name: string }>;
    assert.equal(columns.some((column) => column.name === 'extra_directories'), false);
    db.close();
  });
});
