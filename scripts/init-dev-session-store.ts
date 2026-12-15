import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { initDb } from '../src/lib/db/migrations';
import { activateSessionStore } from '../src/lib/session-store/activate';
import { readCutoverState } from '../src/lib/session-store/cutover';

// Run before either dev process starts. Only initialize a database we created
// exclusively. Existing profiles still require the normal upgrade procedure.
async function initialize() {
  const { ZERONE_DATA_DIR, ZERONE_DEV_PROFILE } = process.env;
  if (!ZERONE_DATA_DIR || !ZERONE_DEV_PROFILE) return;
  const root = resolve(ZERONE_DATA_DIR);
  if (root === join(homedir(), '.zerone')) throw new Error('Use an isolated development data directory');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'zerone.db');
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const existing = new Database(file, { readonly: true, fileMustExist: true });
    try {
      if (readCutoverState(existing) !== 'active') {
        throw new Error('Development SessionStore is inactive. Use a fresh isolated directory or upgrade offline.');
      }
    } finally { existing.close(); }
    return;
  }

  const db = new Database(file, { fileMustExist: true });
  try {
    db.pragma('locking_mode = EXCLUSIVE');
    db.exec('BEGIN EXCLUSIVE; COMMIT');
    initDb(db);
    await activateSessionStore(db, {
      backupParent: join(root, 'backups'),
      legacyRoot: join(root, 'legacy'),
      assertExclusiveStartup() {
        if (db.pragma('locking_mode', { simple: true }) !== 'exclusive' ||
            db.prepare('SELECT 1 FROM chat_sessions LIMIT 1').get()) {
          throw new Error('Development initialization requires an exclusive empty database');
        }
      },
    });
  } finally { db.close(); }
}

initialize().catch(error => { console.error(error); process.exitCode = 1; });
