import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { initDb } from './migrations';
import { resetStaleRuntimeState } from './locks';
import { shouldResetStaleRuntimeState } from './runtime-startup';

function getDbPath(): string {
  const dataDir = process.env.ZERONE_DATA_DIR || path.join(os.homedir(), '.zerone');
  return path.join(dataDir, 'zerone.db');
}

let db: Database.Database | null = null;
let dbPath: string | null = null;
const RESET_PATHS_KEY = '__zerone_reset_runtime_db_paths__' as const;

function getResetRuntimeDbPaths(): Set<string> {
  const globalState = globalThis as Record<string, unknown>;
  if (!globalState[RESET_PATHS_KEY]) {
    globalState[RESET_PATHS_KEY] = new Set<string>();
  }
  return globalState[RESET_PATHS_KEY] as Set<string>;
}

export function getDb(): Database.Database {
  const currentPath = getDbPath();
  if (db && dbPath !== currentPath) {
    closeDb();
  }
  if (!db) {
    dbPath = currentPath;
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    console.log(`[db] Opening database at ${dbPath}`);
    initDb(db);

    // Server process startup: any non-idle runtime state from a previous
    // (killed/crashed) server process is now stale, because the in-memory
    // StreamRegistry has been reset. Reconcile DB state accordingly.
    const resetPaths = getResetRuntimeDbPaths();
    if (shouldResetStaleRuntimeState(process.env) && !resetPaths.has(currentPath)) {
      try {
        resetStaleRuntimeState();
        resetPaths.add(currentPath);
      } catch (err) {
        console.warn('[db] Failed to reset stale runtime state:', err instanceof Error ? err.message : err);
      }
    }
  }
  return db;
}

export function closeDb(): void {
  if (db) {
    try {
      db.close();
      console.log('[db] Database closed gracefully');
    } catch (err) {
      console.warn('[db] Error closing database:', err);
    }
    db = null;
    dbPath = null;
  }
}

function registerShutdownHandlers(): void {
  let shuttingDown = false;

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[db] Received ${signal}, closing database...`);
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { closeAllConversations } = require('../conversation-registry');
      closeAllConversations();
    } catch {
      // best effort
    }
    closeDb();
  };

  process.on('exit', () => shutdown('exit'));
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
    process.exit(0);
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
    process.exit(0);
  });
  if (process.platform === 'win32') {
    process.on('SIGHUP', () => {
      shutdown('SIGHUP');
      process.exit(0);
    });
  }
}

registerShutdownHandlers();
