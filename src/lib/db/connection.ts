import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { abortFtsRebuild, initDb } from './migrations';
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
let runtimeRecoveryTimer: ReturnType<typeof setInterval> | null = null;
const diagnosticLog = createDiagnosticLogger({ source: 'server' });

function recoverStaleRuntimeState(): void {
  try { resetStaleRuntimeState(); }
  catch (err) {
    console.warn('[db] Failed to reset stale runtime state:', err instanceof Error ? err.message : err);
  }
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

    try {
      db = new Database(dbPath);
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = FULL');
      db.pragma('foreign_keys = ON');
      db.pragma('busy_timeout = 5000');
      initDb(db);
      const deploymentBinding = resolveServerDeploymentBinding();
      if (deploymentBinding) {
        ensureDeploymentBinding(db, deploymentBinding);
      }
    } catch (error) {
      try {
        db?.close();
      } catch (closeError) {
        console.warn('[db] Error closing failed database connection:', closeError);
      } finally {
        db = null;
        dbPath = null;
      }
      throw error;
    }

    if (shouldResetStaleRuntimeState(process.env)) {
      recoverStaleRuntimeState();
      // Owners from older builds may have no PID. Revisit once their leases expire,
      // and publish interruption to renderers already connected after startup.
      runtimeRecoveryTimer = setInterval(recoverStaleRuntimeState, 30_000);
      runtimeRecoveryTimer.unref();
    }
  }
  return db;
}

export function closeDb(): void {
  if (runtimeRecoveryTimer) clearInterval(runtimeRecoveryTimer);
  runtimeRecoveryTimer = null;
  if (db) {
    abortFtsRebuild(db);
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
