import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { initDb } from './migrations';
import { resetStaleRuntimeState } from './locks';
import { shouldResetStaleRuntimeState } from './runtime-startup';
import { createDiagnosticLogger } from '../diagnostic-log';
import { ensureDeploymentBinding, resolveServerDeploymentBinding } from './deployment-binding';
import { settleBeforeShutdown } from './shutdown';

function getDbPath(): string {
  // Desktop resolves relative overrides before launching the server, whose cwd differs.
  const dataDir = process.env.ZERONE_DATA_DIR || path.join(os.homedir(), '.zerone');
  return path.join(dataDir, 'zerone.db');
}

let db: Database.Database | null = null;
let dbPath: string | null = null;
const RESET_PATHS_KEY = '__zerone_reset_runtime_db_paths__' as const;
const diagnosticLog = createDiagnosticLogger({ source: 'server' });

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
    db.pragma('synchronous = FULL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    try {
      initDb(db);
      const deploymentBinding = resolveServerDeploymentBinding();
      if (deploymentBinding) {
        ensureDeploymentBinding(db, deploymentBinding);
      }
    } catch (error) {
      db.close();
      db = null;
      dbPath = null;
      throw error;
    }

    // An empty local registry does not imply another process's lease is stale.
    // Reconcile expired legacy work without discarding SDK recovery evidence.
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
      diagnosticLog.info('database-closed');
    } catch (err) {
      console.warn('[db] Error closing database:', err);
    }
    db = null;
    dbPath = null;
  }
}

function registerShutdownHandlers(): void {
  let shuttingDown = false;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { closeAllConversations } = require('../conversation-registry');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { closeSessionRuntimes } = require('../session-store/lifecycle') as typeof import('../session-store/lifecycle');
      const result = await settleBeforeShutdown(async () => {
        const results = await Promise.allSettled([closeSessionRuntimes(), closeAllConversations()]);
        const failed = results.filter((value): value is PromiseRejectedResult => value.status === 'rejected');
        if (failed.length) throw new AggregateError(failed.map(value => value.reason), 'shutdown settlement failed');
      }, closeDb);
      if (result === 'timeout') {
        console.error('[db] Shutdown settlement timed out; journal recovery is required');
        process.exitCode = 1;
      }
    } catch (error) {
      console.error('[db] Shutdown settlement failed:', error);
      process.exitCode = 1;
    }
  };

  // The exit event cannot await. No pending callback runs after this fallback.
  process.on('exit', closeDb);
  const signal = () => { if (!shuttingDown) void shutdown().finally(() => process.exit(process.exitCode ?? 0)); };
  process.on('SIGTERM', signal);
  process.on('SIGINT', signal);
  if (process.platform === 'win32') {
    process.on('SIGHUP', signal);
  }
}

registerShutdownHandlers();
