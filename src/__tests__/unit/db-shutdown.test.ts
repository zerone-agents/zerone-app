/**
 * Unit tests for database graceful shutdown.
 *
 * Run with: npx tsx --test src/__tests__/unit/db-shutdown.test.ts
 *
 * Tests verify that:
 * 1. closeDb() closes the database without errors
 * 2. closeDb() is idempotent (can be called multiple times)
 * 3. getDb() re-opens the database after closeDb()
 * 4. Data persists across close/reopen cycles
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* ignore on exit */ }
  }
});

/* eslint-disable @typescript-eslint/no-require-imports */
const { getDb, closeDb, createSession, getSession } = require('../../lib/db') as typeof import('../../lib/db');

describe('closeDb', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-db-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    cleanupDirs.push(tmpDir);
    closeDb();
  });

  afterEach(() => {
    closeDb();
    if (originalDataDir === undefined) {
      delete process.env.ZERONE_DATA_DIR;
    } else {
      process.env.ZERONE_DATA_DIR = originalDataDir;
    }
  });

  it('should close the database without errors', () => {
    const db = getDb();
    assert.ok(db);
    assert.doesNotThrow(() => closeDb());
  });

  it('should be idempotent (safe to call multiple times)', () => {
    getDb();
    closeDb();
    assert.doesNotThrow(() => closeDb());
    assert.doesNotThrow(() => closeDb());
  });

  it('should allow re-opening the database after close', () => {
    getDb();
    closeDb();
    const db = getDb();
    assert.ok(db);
  });

  it('should persist data across close/reopen cycles', () => {
    const session = createSession('Test Session', 'sonnet', '', tmpDir);
    assert.ok(session);
    assert.equal(session.title, 'Test Session');

    const sessionId = session.id;

    closeDb();
    const db = getDb();
    assert.ok(db);

    const retrieved = getSession(sessionId);
    assert.ok(retrieved);
    assert.equal(retrieved!.title, 'Test Session');
  });

  it('should clean up WAL files after close', () => {
    createSession('WAL Test 1');
    createSession('WAL Test 2');
    createSession('WAL Test 3');

    const dbPath = path.join(tmpDir, 'zerone.db');
    assert.ok(fs.existsSync(dbPath));

    closeDb();

    const walPath = dbPath + '-wal';
    const walExists = fs.existsSync(walPath);
    if (walExists) {
      const walSize = fs.statSync(walPath).size;
      assert.equal(walSize, 0, 'WAL file should be empty after graceful close');
    }
  });

  it('cleanup test fixtures', () => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
