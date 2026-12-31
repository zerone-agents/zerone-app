import { app, BrowserWindow, nativeImage, dialog, session, utilityProcess, ipcMain, shell, Tray, Menu, nativeTheme, globalShortcut, screen, Notification, powerMonitor, powerSaveBlocker } from 'electron';
import { normalizeThemeFamilyId } from '../src/lib/theme/normalize-family';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import { randomBytes, randomUUID } from 'crypto';
import { resolveWebSocketPort } from './server-port';
import { resolveWindowsAppUserModelId } from './app-user-model-id';
import { WorkspaceBrowser } from './workspace-browser';
import { TerminalManager } from './terminal-manager';
import {
  parseTerminalCreatePayload,
  parseTerminalId,
  parseTerminalResizePayload,
  parseTerminalWritePayload,
} from './terminal-ipc-validation';
import { registerMainRendererTerminalCleanup } from './main-renderer-terminal-cleanup';
import { trySilentAuth, startLogin, handleLogout } from './auth-startup';
import {
  getAccessToken,
  getAuthState,
  getLoginPresentation,
  getUserInfo,
  subscribeToAuthState,
} from './auth';
import type { AuthAccountSyncSettled, AuthAccountSyncStateSnapshot, AuthState } from './auth-types';
import { parseLoginCommand } from './auth-ipc';
import { resolveOAuthCallback, usesMacDevWebAuth } from './auth-window';
import { t } from './i18n';
import { initAutoUpdater, setUpdaterWindow, handleCheckForUpdates, handleDownloadUpdate, handleQuitAndInstall, getUpdaterStatus } from './updater';
import { AutoStartManager } from './auto-start';
import { isWindowForeground } from './window-foreground';
import { DEFAULT_MAIN_WINDOW_SIZE, isWindowBoundsVisible, normalizeWindowSize, type WindowBounds, type WindowSize } from './window-size';
import { createDiagnosticLogger, installDiagnosticConsoleLogger } from '../src/lib/diagnostic-log';
import { ShutdownCoordinator, type ShutdownCallResult } from './shutdown-coordinator';
import { ShutdownPromptBroker } from './shutdown-prompt-broker';
import { decideAutomaticShutdownForAccount } from './shutdown-auto-decision';
import { requestAgentsApi } from './agents-api-request';
import { ensureMcpConfigExample } from '../src/lib/mcp-config-example';
import { ensureSkillExample } from '../src/lib/skill-configuration';
import { ensureUserAgentsMd } from '../src/lib/personalization';
import { getDeploymentConfig, initializeDeploymentConfig } from './deployment-config';
import { activateSessionStore } from '../src/lib/session-store/activate';
import { assertExclusiveDesktopStorageStartup } from './session-storage-startup';
import { resolveDataDirectory } from '../src/lib/data-directory';
import { getDb } from '../src/lib/db/connection';
import { consumeCronShutdownToken } from './cron-shutdown-token';
import { consumeDesktopPreviewCredential } from '../src/lib/preview-window-auth';
import { installPreviewRequestInterceptor } from './preview-request-interceptor';
import { startMainControlServer, type MainControlServer } from './main-control-server';

const windowsAppUserModelId = resolveWindowsAppUserModelId({
  platform: process.platform,
  isPackaged: app.isPackaged,
});
if (windowsAppUserModelId) {
  app.setAppUserModelId(windowsAppUserModelId);
}

// A dev profile can run alongside the installed app without sharing its lock.
if (!app.isPackaged && process.env.ZERONE_DATA_DIR && process.env.ZERONE_DEV_PROFILE) {
  const profile = path.resolve(process.env.ZERONE_DEV_PROFILE);
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
}

const hardwareAccelerationConfigPath = path.join(app.getPath('userData'), 'hardware-acceleration.json');
const mainDiagnosticLog = createDiagnosticLogger({ source: 'main' });
const systemDiagnosticLog = createDiagnosticLogger({ source: 'system' });
installDiagnosticConsoleLogger('main');

function isHardwareAccelerationEnabled(): boolean {
  try {
    const config = JSON.parse(fs.readFileSync(hardwareAccelerationConfigPath, 'utf-8')) as { enabled?: unknown };
    return config.enabled === true;
  } catch {
    return false;
  }
}

function logGpuDiagnostic(event: string, details: Record<string, unknown> = {}): void {
  systemDiagnosticLog.info(`gpu.${event}`, { hardwareAccelerationEnabled, ...details });
}

function logPowerDiagnostic(event: string, details: Record<string, unknown> = {}): void {
  const now = Date.now();
  const entry = JSON.stringify({
    timestamp: new Date(now).toISOString(),
    event,
    appActivityKeepaliveEnabled: appActivityKeepaliveBlockerId !== null,
    onBatteryPower: powerMonitor.isOnBatteryPower(),
    idleState: powerMonitor.getSystemIdleState(60),
    ...details,
  });
  systemDiagnosticLog.info(`power.${event}`, {
    appActivityKeepaliveEnabled: appActivityKeepaliveBlockerId !== null,
    onBatteryPower: powerMonitor.isOnBatteryPower(),
    idleState: powerMonitor.getSystemIdleState(60),
    ...details,
  });
  console.log(`[power] ${entry}`);
}

const hardwareAccelerationEnabled = isHardwareAccelerationEnabled();
if (!hardwareAccelerationEnabled) {
  app.disableHardwareAcceleration();
}

/**
 * Return a copy of process.env without __NEXT_PRIVATE_* variables.
 *
 * The bundled Next.js standalone server sets these at runtime
 * (e.g. __NEXT_PRIVATE_STANDALONE_CONFIG, __NEXT_PRIVATE_ORIGIN).
 * If they leak into child-process environments they cause every
 * other Next.js project on the machine to skip its own config
 * loading, breaking builds and dev servers.
 */
function sanitizedProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  const removedDeploymentVariables = new Set([
    'AUTH_BACKEND_URL',
    'AGENTS_API_URL',
    'AUTH_TENANT',
    'ZERONE_DEPLOYMENT_ID',
    'ZERONE_DEPLOYMENT_FINGERPRINT',
  ]);
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('__NEXT_PRIVATE_') && !removedDeploymentVariables.has(key) && value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

let mainWindow: BrowserWindow | null = null;
let initialServerReady = false;
let serverProcess: Electron.UtilityProcess | null = null;
let serverPort: number | null = null;
let workspaceBrowser: WorkspaceBrowser | null = null;
let browserAccount: string | null = null;
let wsServerPort: number | null = null;
let serverErrors: string[] = [];
let serverExited = false;
let serverExitCode: number | null = null;
let userShellEnv: Record<string, string> = {};
let isQuitting = false;
let tray: Tray | null = null;
let forceQuit = false;
let trayCloseHintShown = false;
const cronShutdownToken = consumeCronShutdownToken(process.env, app.isPackaged);
const previewRequestCredential = consumeDesktopPreviewCredential(process.env, app.isPackaged, () => randomBytes(32).toString('hex'));
const mainControlToken = process.env.ZERONE_MAIN_CONTROL_TOKEN || randomBytes(32).toString('hex');
const configuredMainControlPort = (() => {
  const value = Number(process.env.ZERONE_MAIN_CONTROL_PORT);
  return Number.isInteger(value) && value > 0 ? value : 0;
})();
let mainControlServer: MainControlServer | null = null;

async function ensureMainControlServer(): Promise<MainControlServer> {
  if (mainControlServer) return mainControlServer;
  mainControlServer = await startMainControlServer({
    token: mainControlToken,
    port: configuredMainControlPort,
    allowedRoots: [
      path.join(os.homedir(), '.agents', 'skills'),
      path.join(os.homedir(), '.zerone', 'skills'),
    ],
    trashItem: target => shell.trashItem(target),
  });
  return mainControlServer;
}
let mainWindowSizeSaveTimer: NodeJS.Timeout | null = null;
let authInitializationPromise: Promise<AuthState> | null = null;
let authStateSubscribed = false;
const accountSyncLaunchId = `${Date.now().toString().padStart(13, '0')}-${randomUUID()}`;
let accountSyncSeq = 0;
let accountSyncServiceEpoch = 0;
let activeAccountSyncServiceEpoch = 0;
let latestAccountSyncRequestedSeq = 0;

// ── Power save blocker state (reference-counted for concurrent streams) ──
let powerBlockerId: number | null = null;
let appActivityKeepaliveBlockerId: number | null = null;
const activeStreamSessions = new Set<string>();
const DEFAULT_SHORTCUT = process.platform === 'darwin' ? 'Control+`' : 'Alt+`';
let currentShortcut: string | null = null;

const isDev = !app.isPackaged;
const terminalManager = new TerminalManager(undefined, isDev);

// Next.js/Turbopack intentionally uses dynamic evaluation in development for
// fast refresh. Keep Electron's development-only diagnostic from obscuring
// real warnings; packaged builds retain the production CSP from next.config.ts.
if (isDev) {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
}

const autoStartManager = new AutoStartManager();
let isAutoStartMode = false;

function getTrustedAccountKey(): string | null {
  const state = getAuthState();
  if (state.status !== 'authenticated') return null;
  return JSON.stringify([state.user.tenant_id, state.user.id]);
}

interface TrustedAccountSyncResult {
  ok: boolean;
  status: number;
  applied: boolean;
  accountKey: string | null;
  seq: number | null;
  requestSeq: number;
  requestAccountKey: string | null;
}

const ACCOUNT_SYNC_REQUEST_TIMEOUT_MS = 15_000;
const SERVICE_READY_SYNC_RETRY_DELAYS_MS = [500, 1_500, 3_000, 5_000];

let accountSyncSettledRevision = 0;
let latestAccountSyncSettled: AuthAccountSyncSettled | null = null;
let inFlightManualAccountSync: Promise<AuthAccountSyncStateSnapshot> | null = null;

function failedAccountSyncResult(status: number, requestSeq: number, requestAccountKey: string | null): TrustedAccountSyncResult {
  return {
    ok: false,
    status,
    applied: false,
    accountKey: null,
    seq: null,
    requestSeq,
    requestAccountKey,
  };
}

function isTrustedAccountSyncVerified(result: TrustedAccountSyncResult): boolean {
  return result.ok && result.applied
    && result.seq === result.requestSeq
    && result.accountKey === result.requestAccountKey;
}

function postTrustedAccountSync(
  accountKey: string | null,
  metadata: { launchId: string; serviceId: string; seq: number },
): Promise<TrustedAccountSyncResult> {
  if (!serverPort) return Promise.resolve(failedAccountSyncResult(0, metadata.seq, accountKey));
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http') as typeof import('http');
    const body = JSON.stringify({
      accountKey,
      launchId: metadata.launchId,
      serviceId: metadata.serviceId,
      seq: metadata.seq,
    });
    return new Promise<TrustedAccountSyncResult>((resolve) => {
      let settled = false;
      const finish = (result: TrustedAccountSyncResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const req = http.request({
        hostname: '127.0.0.1',
        port: serverPort,
        path: '/api/auth/current-account',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cronShutdownToken}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => { if (text.length < 4096) text += chunk; });
        res.on('end', () => {
          let parsed: { ok?: unknown; applied?: unknown; accountKey?: unknown; seq?: unknown } = {};
          try { parsed = JSON.parse(text) as typeof parsed; } catch { /* invalid body */ }
          const status = res.statusCode ?? 0;
          finish({
            ok: status >= 200 && status < 300 && parsed.ok === true,
            status,
            applied: parsed.applied === true,
            accountKey: parsed.accountKey === null
              ? null : typeof parsed.accountKey === 'string' ? parsed.accountKey : null,
            seq: typeof parsed.seq === 'number' && Number.isInteger(parsed.seq) ? parsed.seq : null,
            requestSeq: metadata.seq,
            requestAccountKey: accountKey,
          });
        });
      });
      req.on('error', () => finish(failedAccountSyncResult(0, metadata.seq, accountKey)));
      // Cold-start route compilation, FTS maintenance, or SQLite locks can delay
      // initial sync in both dev and packaged builds.
      req.setTimeout(ACCOUNT_SYNC_REQUEST_TIMEOUT_MS, () => { req.destroy(); finish(failedAccountSyncResult(0, metadata.seq, accountKey)); });
      req.write(body);
      req.end();
    });
  } catch {
    return Promise.resolve(failedAccountSyncResult(0, metadata.seq, accountKey));
  }
}

function publishAccountSyncSettled(result: TrustedAccountSyncResult): void {
  const settled: AuthAccountSyncSettled = {
    revision: ++accountSyncSettledRevision,
    requestSeq: result.requestSeq,
    accountKey: result.accountKey,
    verified: isTrustedAccountSyncVerified(result),
    ok: result.ok,
    applied: result.applied,
    status: result.status,
  };
  latestAccountSyncSettled = settled;
  // The sync slice is also compiled in isolation by unit tests without a window.
  if (typeof mainWindow === 'undefined' || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('auth:account-sync-settled', settled);
}

function getAccountSyncStateSnapshot(): AuthAccountSyncStateSnapshot {
  return {
    revision: accountSyncSettledRevision,
    latest: latestAccountSyncSettled,
    latestRequestSeq: latestAccountSyncRequestedSeq,
  };
}

async function enforceTrustedAccountSyncBlock(
  failedSeq: number,
  metadata: { launchId: string; serviceId: string },
): Promise<void> {
  if (failedSeq !== latestAccountSyncRequestedSeq) return;
  const blockSeq = ++accountSyncSeq;
  latestAccountSyncRequestedSeq = blockSeq;
  const result = await postTrustedAccountSync(null, {
    launchId: metadata.launchId,
    serviceId: metadata.serviceId,
    seq: blockSeq,
  });
  if (blockSeq === latestAccountSyncRequestedSeq) {
    publishAccountSyncSettled(result);
    if (!isTrustedAccountSyncVerified(result)) {
      console.error('[main] Failed to block Cron dispatch after trusted account sync failure');
    }
  }
}

/** Sync Electron's authoritative tenant/account state to the local server DB. */
async function syncTrustedAccountToServer(state: AuthState): Promise<TrustedAccountSyncResult> {
  const accountKey = state.status === 'authenticated'
    ? JSON.stringify([state.user.tenant_id, state.user.id]) : null;
  const eventSeq = ++accountSyncSeq;
  latestAccountSyncRequestedSeq = eventSeq;
  const launchId = accountSyncLaunchId;
  const serviceId = String(activeAccountSyncServiceEpoch || 1);
  let result: TrustedAccountSyncResult;
  if (!serverPort) {
    result = failedAccountSyncResult(0, eventSeq, accountKey);
  } else {
    result = await postTrustedAccountSync(accountKey, { launchId, serviceId, seq: eventSeq });
    if (eventSeq !== latestAccountSyncRequestedSeq) return result;
    if (!isTrustedAccountSyncVerified(result)) {
      await enforceTrustedAccountSyncBlock(eventSeq, { launchId, serviceId });
    }
  }
  if (eventSeq === latestAccountSyncRequestedSeq) publishAccountSyncSettled(result);
  return result;
}

function sleepForAccountSyncRetry(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasVerifiedAccountSyncSince(state: AuthState, afterSeq: number): boolean {
  const expectedAccountKey = state.status === 'authenticated'
    ? JSON.stringify([state.user.tenant_id, state.user.id]) : null;
  return latestAccountSyncSettled !== null
    && latestAccountSyncSettled.requestSeq > afterSeq
    && latestAccountSyncSettled.requestSeq === latestAccountSyncRequestedSeq
    && latestAccountSyncSettled.verified === true
    && latestAccountSyncSettled.accountKey === expectedAccountKey;
}

/** Explicit, verified account sync whenever a (re)started server service is ready. */
async function syncTrustedAccountForServiceReady(options?: {
  retryDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}): Promise<void> {
  const epoch = activeAccountSyncServiceEpoch;
  const retryDelaysMs = options?.retryDelaysMs ?? SERVICE_READY_SYNC_RETRY_DELAYS_MS;
  const sleep = options?.sleep ?? sleepForAccountSyncRetry;

  let lastResult = await syncTrustedAccountToServer(getAuthState());
  if (isTrustedAccountSyncVerified(lastResult)) return;

  // Any receipt mismatch (including ok/applied true with a wrong seq or
  // accountKey) is a failure: dispatch was blocked above; retry with bounded
  // backoff and fresh seq values so transient cold-start busyness recovers.
  for (const delayMs of retryDelaysMs) {
    await sleep(delayMs);
    if (activeAccountSyncServiceEpoch !== epoch) return;
    if (hasVerifiedAccountSyncSince(getAuthState(), lastResult.requestSeq)) return;
    lastResult = await syncTrustedAccountToServer(getAuthState());
    if (isTrustedAccountSyncVerified(lastResult)) return;
  }

  console.error('[main] Trusted account sync failed after server service ready; Cron dispatch remains blocked');
}

/** Single-flight manual re-sync using main's authoritative auth state only. */
async function retryTrustedAccountSync(): Promise<AuthAccountSyncStateSnapshot> {
  if (inFlightManualAccountSync) return inFlightManualAccountSync;
  const task = (async () => {
    try {
      await syncTrustedAccountToServer(getAuthState());
    } catch (err) {
      console.error('[main] Manual trusted account sync retry failed:', err);
    }
    return getAccountSyncStateSnapshot();
  })();
  inFlightManualAccountSync = task;
  try {
    return await task;
  } finally {
    if (inFlightManualAccountSync === task) {
      inFlightManualAccountSync = null;
    }
  }
}

function markServerServiceReady(port: number): void {
  serverPort = port;
  activeAccountSyncServiceEpoch = ++accountSyncServiceEpoch;
}

async function consumeAdjacentAutoResumeOnStartup(): Promise<void> {
  if (!serverPort) return;
  const accountKey = getTrustedAccountKey();
  if (!accountKey) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http');
    const body = JSON.stringify({
      currentVersion: app.getVersion(),
      currentAccountKey: accountKey,
    });
    await new Promise<void>((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: serverPort,
        path: '/api/chat/shutdown/consume',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cronShutdownToken}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      }, (res: { resume: () => void; on: (event: string, callback: () => void) => void }) => {
        res.resume();
        res.on('end', resolve);
      });
      req.on('error', resolve);
      req.setTimeout(5_000, () => { req.destroy(); resolve(); });
      req.write(body);
      req.end();
    });
  } catch {
    // Best effort; startup proceeds cleanly even if consume endpoint is unreachable.
  }
}

function clearPendingShutdownPrompt(): void {
  shutdownPromptBroker.cancelForWindowInvalidated();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shutdown:clear');
  }
}

async function initializeAuthenticationAfterServerReady(): Promise<AuthState> {
  if (!authStateSubscribed) {
    await subscribeToAuthState((nextState) => {
      if (nextState.status === 'signed_out' || nextState.status === 'authenticated') {
        const account = nextState.status === 'authenticated'
          ? JSON.stringify([nextState.user.tenant_id, nextState.user.id]) : null;
        const accountChanged = account !== browserAccount;
        if (!account || accountChanged) {
          workspaceBrowser?.reset();
          clearPendingShutdownPrompt();
        }
        browserAccount = account;
        if (nextState.status === 'authenticated') {
          void consumeAdjacentAutoResumeOnStartup();
        }
      }
      void syncTrustedAccountToServer(nextState);
      mainWindow?.webContents.send('auth:state-changed', nextState);
    });
    authStateSubscribed = true;
    void syncTrustedAccountToServer(getAuthState());
  }
  if (!authInitializationPromise) {
    authInitializationPromise = trySilentAuth().then((state) => {
      void syncTrustedAccountToServer(state);
      if (state.status === 'authenticated') {
        void consumeAdjacentAutoResumeOnStartup();
      }
      return state;
    });
  }
  // Every service readiness explicitly syncs the current account for this
  // service epoch and verifies the server accepted it (failure blocks dispatch).
  await syncTrustedAccountForServiceReady();
  return authInitializationPromise;
}

app.on('select-client-certificate', (event, contents, _url, _certificates, callback) => {
  // Do not let a guest site automatically select a personal client certificate.
  if (!contents || !workspaceBrowser?.ownsSession(contents.session)) return;
  event.preventDefault();
  callback();
});

app.on('render-process-gone', (_event, details) => {
  logGpuDiagnostic('render-process-gone', { details });
  shutdownPromptBroker.cancelForWindowInvalidated();
});
app.on('child-process-gone', (_event, details) => {
  logGpuDiagnostic('child-process-gone', { details });
});

process.on('uncaughtException', (err) => {
  console.error('[main] UNCAUGHT EXCEPTION:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[main] UNHANDLED REJECTION:', reason);
});
process.on('beforeExit', (code) => {
  console.log('[main] beforeExit, code:', code);
});

/**
 * Gracefully shut down the server process.
 * Sends kill() (SIGTERM) first, waits up to 3s for exit,
 * then force-kills via process.kill(pid, SIGKILL) as fallback.
 */
function killServer(): Promise<void> {
  return new Promise((resolve) => {
    if (!serverProcess) {
      resolve();
      return;
    }

    const pid = serverProcess.pid;

    const timeout = setTimeout(() => {
      // Force kill — on Windows use taskkill to kill the entire process tree
      if (pid) {
        try {
          if (process.platform === 'win32') {
            spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' });
          } else {
            process.kill(pid, 'SIGKILL');
          }
        } catch { /* already dead */ }
      }
      serverProcess = null;
      resolve();
    }, 3000);

    serverProcess.on('exit', () => {
      clearTimeout(timeout);
      serverProcess = null;
      resolve();
    });

    // On Windows, SIGTERM is not supported — use taskkill to kill the tree
    if (process.platform === 'win32' && pid) {
      spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' });
    } else {
      serverProcess.kill();
    }
  });
}

/**
 * Check if the remote bridge is currently active by querying the local API.
 */
async function isBridgeActive(): Promise<boolean> {
  if (!serverPort) return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http');
    return await new Promise<boolean>((resolve) => {
      const req = http.get(`http://127.0.0.1:${serverPort}/api/bridge`, (res: { statusCode?: number; on: (event: string, cb: (data?: Buffer) => void) => void }) => {
        let body = '';
        res.on('data', (data?: Buffer) => { if (data) body += data.toString(); });
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            resolve(data.running === true);
          } catch {
            resolve(false);
          }
        });
      });
      req.on('error', () => resolve(false));
      req.setTimeout(2000, () => { req.destroy(); resolve(false); });
    });
  } catch {
    return false;
  }
}

/**
 * Stop the remote bridge by posting to the local API.
 */
async function stopBridge(): Promise<void> {
  if (!serverPort) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http');
    await new Promise<void>((resolve) => {
      const postData = JSON.stringify({ action: 'stop' });
      const req = http.request({
        hostname: '127.0.0.1',
        port: serverPort,
        path: '/api/bridge',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
      }, () => { resolve(); });
      req.on('error', () => resolve());
      req.setTimeout(3000, () => { req.destroy(); resolve(); });
      req.write(postData);
      req.end();
    });
  } catch {
    // ignore — bridge may already be stopped
  }
}

/**
 * Ask the loopback service to drain cron executions before its process exits.
 * The server kill remains the fallback if shutdown does not finish within 6s.
 */
async function stopCronRuntime(): Promise<void> {
  if (!serverPort) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http');
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve();
      };
      const timeout = setTimeout(() => {
        req.destroy();
        finish();
      }, 6_000);
      const req = http.request({
        hostname: '127.0.0.1',
        port: serverPort,
        path: '/api/cron/shutdown',
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${cronShutdownToken}`,
        },
      }, (res: { resume: () => void; on: (event: string, callback: () => void) => void }) => {
        res.resume();
        res.on('end', finish);
      });
      req.on('error', finish);
      req.end();
    });
  } catch {
    // ignore — the local service may already be stopped
  }
}

async function postCronPowerAction(action: 'suspend' | 'resume'): Promise<void> {
  if (!serverPort) return;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const http = require('http');
  const body = JSON.stringify({ action });
  await new Promise<void>((resolve) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: serverPort,
      path: '/api/automation/power',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${cronShutdownToken}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res: { resume: () => void; on: (event: string, callback: () => void) => void }) => {
      res.resume();
      res.on('end', resolve);
    });
    req.on('error', resolve);
    req.setTimeout(1_000, () => { req.destroy(); resolve(); });
    req.write(body);
    req.end();
  });
}

async function stopActiveChatSessionsForQuit(payload?: {
  shutdownId: string;
  intent: 'quit' | 'restart' | 'update_install';
  source: string;
  fromVersion: string;
  approvedGenerationKeys: Array<{ processId?: string; sessionId: string; generationId: string }>;
  vetoedGenerationKeys: Array<{ processId?: string; sessionId: string; generationId: string }>;
  allowAutoResume: boolean;
  accountKey?: string | null;
  proceedWithoutAutoResume?: boolean;
  deferActivation?: boolean;
}): Promise<ShutdownCallResult> {
  if (!serverPort) {
    return { drained: true, intentPersisted: false };
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http');
    // Preserve an explicit null accountKey (unauthorized drain); never refill
    // with whichever account happens to be signed in at send time.
    const enrichedPayload = payload
      ? { ...payload, accountKey: payload.accountKey !== undefined ? payload.accountKey : getTrustedAccountKey() }
      : undefined;
    const body = enrichedPayload ? JSON.stringify(enrichedPayload) : '';
    return await new Promise<ShutdownCallResult>((resolve) => {
      let settled = false;
      const finish = (result: ShutdownCallResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(result);
      };
      const timeout = setTimeout(() => {
        req.destroy();
        finish({ drained: false, intentPersisted: false });
      }, 6_000);
      const req = http.request({
        hostname: '127.0.0.1',
        port: serverPort,
        path: '/api/chat/shutdown',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cronShutdownToken}`,
          ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
        },
      }, (res: { on: (event: string, callback: (chunk?: Buffer) => void) => void }) => {
        let raw = '';
        res.on('data', (chunk?: Buffer) => { if (chunk) raw += chunk.toString(); });
        res.on('end', () => {
          try {
            const parsed = raw ? JSON.parse(raw) as Partial<ShutdownCallResult> : {};
            finish({
              drained: parsed.drained === true,
              intentPersisted: parsed.intentPersisted === true,
              requiresUserChoice: parsed.requiresUserChoice === true,
              aborted: parsed.aborted === true,
            });
          } catch {
            finish({ drained: false, intentPersisted: false });
          }
        });
      });
      req.on('error', () => finish({ drained: false, intentPersisted: false }));
      if (body) req.write(body);
      req.end();
    });
  } catch {
    // The local server can already be unavailable; application quit must proceed.
    return { drained: false, intentPersisted: false };
  }
}

async function abortActiveChatShutdown(shutdownId: string): Promise<void> {
  if (!serverPort) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http');
    const body = JSON.stringify({ shutdownId });
    await new Promise<void>((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: serverPort,
        path: '/api/chat/shutdown/abort',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cronShutdownToken}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      }, (res: { resume: () => void; on: (event: string, callback: () => void) => void }) => {
        res.resume();
        res.on('end', resolve);
      });
      req.on('error', resolve);
      req.setTimeout(2_000, () => { req.destroy(); resolve(); });
      req.write(body);
      req.end();
    });
  } catch {
    // best effort
  }
}

async function finalizeActiveChatShutdownBatch(payload: {
  shutdownId: string;
  finalIntent: 'quit' | 'restart' | 'update_install';
  fromVersion: string;
  status: 'completed' | 'degraded';
}): Promise<{ activated: boolean }> {
  if (!serverPort) return { activated: false };
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http');
    const body = JSON.stringify(payload);
    return await new Promise<{ activated: boolean }>((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: serverPort,
        path: '/api/chat/shutdown/finalize',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cronShutdownToken}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      }, (res: { on: (event: string, callback: (chunk?: Buffer) => void) => void }) => {
        let raw = '';
        res.on('data', (chunk?: Buffer) => { if (chunk) raw += chunk.toString(); });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw) as { activated?: boolean };
            resolve({ activated: parsed.activated === true });
          } catch {
            resolve({ activated: false });
          }
        });
      });
      req.on('error', () => resolve({ activated: false }));
      req.setTimeout(2_000, () => { req.destroy(); resolve({ activated: false }); });
      req.write(body);
      req.end();
    });
  } catch {
    return { activated: false };
  }
}

const shutdownPromptBroker = new ShutdownPromptBroker();

const sendShutdownPromptToWindow = (
  channel: 'shutdown:prompt' | 'shutdown:proceed-prompt',
  payload: unknown,
) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
};

async function fetchShutdownCandidates(): Promise<Array<{
  processId: string;
  sessionId: string;
  generationId: string;
  title: string;
  originKind: string | null;
  eligibleForAutoResume: boolean;
  blockReason: string | null;
}>> {
  if (!serverPort) return [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http');
    return await new Promise((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: serverPort,
        path: '/api/chat/shutdown/candidates',
        method: 'GET',
        headers: { Authorization: `Bearer ${cronShutdownToken}` },
      }, (res: { on: (event: string, callback: (chunk?: Buffer) => void) => void }) => {
        let raw = '';
        res.on('data', (chunk?: Buffer) => { if (chunk) raw += chunk.toString(); });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw) as { candidates?: Array<{
              processId: string; sessionId: string; generationId: string;
              title: string; originKind: string | null; eligibleForAutoResume: boolean; blockReason: string | null;
            }> };
            resolve(Array.isArray(parsed.candidates) ? parsed.candidates : []);
          } catch {
            resolve([]);
          }
        });
      });
      req.on('error', () => resolve([]));
      req.setTimeout(2_000, () => { req.destroy(); resolve([]); });
      req.end();
    });
  } catch {
    return [];
  }
}

const shutdownCoordinator = new ShutdownCoordinator({
  createId: () => randomUUID(),
  getAppVersion: () => app.getVersion(),
  canInstallUpdate: () => getUpdaterStatus().status === 'downloaded',
  onInstallFailureFallback: (error) => {
    mainDiagnosticLog.error('update-install-failed-after-stop-services', error);
    try { app.relaunch(); } catch { /* best effort */ }
    app.exit(1);
  },
  // CEO policy (#310): no confirmation dialog and no waiting on any exit path
  // (quit / restart / update install / tray quit). Every eligible safe task is
  // approved by default and resumes silently; the server still enforces all
  // eligibility guards, so unsafe tasks are never auto-dispatched.
  confirmShutdown: async () => decideAutomaticShutdownForAccount({
    getAccountKey: getTrustedAccountKey,
    fetchCandidates: fetchShutdownCandidates,
  }),
  confirmProceedWithoutAutoResume: async () => 'proceed',
  sendShutdownRequest: (payload) => stopActiveChatSessionsForQuit(payload),
  finalizeShutdownBatch: (payload) => finalizeActiveChatShutdownBatch(payload),
  sendShutdownAbort: (shutdownId) => abortActiveChatShutdown(shutdownId),
  stopServices: async () => {
    try { globalShortcut.unregisterAll(); } catch { /* isolate step */ }
    try { terminalManager.killAll(); } catch { /* isolate step */ }
    try { destroyTray(); } catch { /* isolate step */ }
    if (mainControlServer) {
      try { await mainControlServer.close(); } catch { /* isolate step */ }
    }
    if (serverProcess) {
      try { await stopBridge(); } catch { /* isolate step */ }
      try { await stopCronRuntime(); } catch { /* isolate step */ }
      try { await killServer(); } catch { /* isolate step */ }
    }
  },
  onEnterExiting: () => {
    isQuitting = true;
    forceQuit = true;
  },
  executeQuit: () => {
    app.exit(0);
  },
  executeRestart: () => {
    app.relaunch();
    app.exit(0);
  },
  executeUpdateInstall: async () => {
    await handleQuitAndInstall();
  },
});

function setApplicationActivityKeepalive(enabled: boolean): void {
  if (enabled && appActivityKeepaliveBlockerId === null) {
    appActivityKeepaliveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    systemDiagnosticLog.info('app-activity-keepalive-started');
  } else if (!enabled && appActivityKeepaliveBlockerId !== null) {
    powerSaveBlocker.stop(appActivityKeepaliveBlockerId);
    appActivityKeepaliveBlockerId = null;
    systemDiagnosticLog.info('app-activity-keepalive-stopped');
  }
}

async function syncApplicationActivityKeepalive(): Promise<void> {
  if (!serverPort) return;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const http = require('http');
  await new Promise<void>((resolve) => {
    const req = http.get(`http://127.0.0.1:${serverPort}/api/settings/app`, (res: { on: (event: string, callback: (chunk?: Buffer) => void) => void }) => {
      let body = '';
      res.on('data', (chunk?: Buffer) => { if (chunk) body += chunk.toString(); });
      res.on('end', () => {
        try {
          const data = JSON.parse(body) as { settings?: { app_activity_keepalive?: string } };
          setApplicationActivityKeepalive(data.settings?.app_activity_keepalive === 'true');
        } catch {
          // Keep the default disabled when settings cannot be read.
        }
        resolve();
      });
    });
    req.on('error', resolve);
    req.setTimeout(2_000, () => { req.destroy(); resolve(); });
  });
}

function shouldShowTrayCloseHint(): boolean {
  if (trayCloseHintShown) return false;
  trayCloseHintShown = true;
  try {
    const cache = fs.existsSync(themeCachePath)
      ? JSON.parse(fs.readFileSync(themeCachePath, 'utf-8')) as Record<string, unknown>
      : {};
    if (cache.trayCloseHintShown === true) return false;
    cache.trayCloseHintShown = true;
    fs.writeFileSync(themeCachePath, JSON.stringify(cache), 'utf-8');
    return true;
  } catch {
    return true;
  }
}

function getStoredShortcut(): string {
  try {
    if (fs.existsSync(themeCachePath)) {
      const data = JSON.parse(fs.readFileSync(themeCachePath, 'utf-8'));
      if (data.globalShortcut) return data.globalShortcut;
    }
  } catch { /* ignore */ }
  return DEFAULT_SHORTCUT;
}

function persistShortcut(accelerator: string): void {
  try {
    let cache: Record<string, string> = {};
    if (fs.existsSync(themeCachePath)) {
      cache = JSON.parse(fs.readFileSync(themeCachePath, 'utf-8'));
    }
    cache.globalShortcut = accelerator;
    fs.writeFileSync(themeCachePath, JSON.stringify(cache), 'utf-8');
  } catch { /* ignore */ }
}

function toggleWindowVisibility(): void {
  if (!mainWindow) {
    showOrRestoreWindow();
    return;
  }
  const isFrontAndVisible = mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused();
  if (isFrontAndVisible) {
    mainWindow.hide();
  } else {
    showOrRestoreWindow();
    setTimeout(() => {
      mainWindow?.webContents.send('shortcut:focus-input');
    }, 150);
  }
}

function registerGlobalShortcut(accelerator: string): boolean {
  globalShortcut.unregisterAll();
  const success = globalShortcut.register(accelerator, toggleWindowVisibility);
  if (success) {
    currentShortcut = accelerator;
  } else {
    if (currentShortcut) {
      globalShortcut.register(currentShortcut, toggleWindowVisibility);
    }
  }
  return success;
}

/**
 * Create or update the system tray icon.
 * Handles both "minimize-to-tray" and "bridge background" modes.
 */
function ensureTray(): void {
  if (tray) {
    return;
  }

  let iconPath: string;
  if (process.platform === 'darwin') {
    iconPath = isDev
      ? path.join(process.cwd(), 'build', 'icon-template.png')
      : path.join(process.resourcesPath, 'icon-template.png');
  } else if (process.platform === 'win32') {
    iconPath = isDev
      ? path.join(process.cwd(), 'build', 'icon-tray.png')
      : path.join(process.resourcesPath, 'icon-tray.png');
  } else {
    iconPath = getIconPath();
  }

  let trayIcon: Electron.NativeImage;
  if (process.platform === 'win32') {
    const scaleFactor = screen.getPrimaryDisplay().scaleFactor;
    const traySize = Math.ceil(16 * scaleFactor);
    trayIcon = nativeImage.createFromPath(iconPath).resize({ width: traySize, height: traySize });
  } else if (process.platform === 'darwin') {
    trayIcon = nativeImage.createFromPath(iconPath);
  } else {
    trayIcon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  }

  // macOS: mark as template image for automatic dark mode adaptation
  if (process.platform === 'darwin') {
    trayIcon.setTemplateImage(true);
  }

  tray = new Tray(trayIcon);
  tray.setToolTip(t('tray.tooltip'));

  const contextMenu = Menu.buildFromTemplate([
    {
      label: t('tray.showWindow'),
      click: () => {
        showOrRestoreWindow();
      },
    },
    { type: 'separator' },
    {
      label: t('tray.quit'),
      click: async () => {
        if (mainWindow) {
          mainWindow.show();
        }
        await shutdownCoordinator.requestShutdown({ source: 'tray.quit', intent: 'quit' });
      },
    },
  ]);
  tray.setContextMenu(contextMenu);

  tray.on('click', () => {
    if (mainWindow && mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      showOrRestoreWindow();
    }
  });

  tray.on('double-click', () => {
    showOrRestoreWindow();
  });
}

function destroyTray(): void {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}

/**
 * Show the existing hidden window or create a new one.
 */
function showOrRestoreWindow(): void {
  if (!initialServerReady) return;
  if (mainWindow) {
    restoreMainWindowSize(mainWindow);
    mainWindow.show();
    mainWindow.focus();
  } else {
    createWindow(`http://127.0.0.1:${serverPort || 3000}`);
  }
}

/**
 * Read the user's full shell environment by running a login shell.
 * When Electron is launched from Dock/Finder (macOS) or desktop launcher
 * (Linux), process.env is very limited and won't include vars from
 * .zshrc/.bashrc (e.g. API keys, nvm PATH).
 */
function loadUserShellEnv(): Record<string, string> {
  // Windows GUI apps inherit the full user environment
  if (process.platform === 'win32') {
    return {};
  }
  try {
    const shell = process.env.SHELL || '/bin/zsh';
    const result = execFileSync(shell, ['-ilc', 'env'], {
      timeout: 5000,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const env: Record<string, string> = {};
    for (const line of result.split('\n')) {
      const idx = line.indexOf('=');
      if (idx > 0) {
        const key = line.slice(0, idx);
        const value = line.slice(idx + 1);
        env[key] = value;
      }
    }
    return env;
  } catch (err) {
    console.warn('Failed to load user shell env:', err);
    return {};
  }
}

/**
 * Build an expanded PATH that includes common locations for node, npm globals,
 * nvm, Homebrew, and other tool paths. Shared by the server launcher and install orchestrator.
 */
function getExpandedShellPath(): string {
  const home = os.homedir();
  const shellPath = userShellEnv.PATH || process.env.PATH || '';
  const sep = path.delimiter;

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const winExtra = [
      path.join(home, '.zerone', 'bin'),
      path.join(appData, 'npm'),
      path.join(localAppData, 'npm'),
      path.join(home, '.npm-global', 'bin'),
      path.join(home, '.local', 'bin'),
    ];
    const allParts = [shellPath, ...winExtra].join(sep).split(sep).filter(Boolean);
    return [...new Set(allParts)].join(sep);
  } else {
    const basePath = `/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`;
    const raw = `${basePath}:${home}/.zerone/bin:${home}/.npm-global/bin:${home}/.local/bin:${shellPath}`;
    const allParts = raw.split(':').filter(Boolean);
    return [...new Set(allParts)].join(':');
  }
}

function getPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Failed to get port')));
      }
    });
  });
}

function getWebSocketPort(): Promise<number> {
  return getPort();
}

async function waitForServer(port: number, timeout = 45000): Promise<void> {
  const start = Date.now();

  if (process.platform === 'win32') {
    await new Promise(r => setTimeout(r, 2000));
  }

  let lastError = '';
  while (Date.now() - start < timeout) {
    if (serverExited) {
      throw new Error(
        `Server process exited with code ${serverExitCode}.\n\n${serverErrors.join('\n')}`
      );
    }
    try {
      await new Promise<void>((resolve, reject) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const http = require('http');
        const req = http.get({
          hostname: '127.0.0.1',
          port,
          path: '/api/health',
          family: 4,
          timeout: process.platform === 'win32' ? 8000 : 3000,
        }, (res: { statusCode?: number }) => {
          if (res.statusCode === 200) resolve();
          else reject(new Error(`Status ${res.statusCode}`));
        });
        req.on('error', (err: Error) => reject(err));
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('request timeout'));
        });
      });
      return;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      await new Promise(r => setTimeout(r, 500));
    }
  }
  throw new Error(
    `Server startup timeout after ${timeout / 1000}s.\n\nLast health-check error: ${lastError}\n\n${serverErrors.length > 0 ? 'Server output:\n' + serverErrors.slice(-10).join('\n') : 'No server output captured.'}`
  );
}

function startServer(port: number, wsPort: number): Electron.UtilityProcess {
  const standaloneDir = path.join(process.resourcesPath, 'standalone');
  const serverPath = path.join(standaloneDir, 'server.js');
  const deployment = getDeploymentConfig();

  console.log(`Server path: ${serverPath}`);
  console.log(`Standalone dir: ${standaloneDir}`);

  serverErrors = [];
  serverExited = false;
  serverExitCode = null;
  mainDiagnosticLog.info('server-starting', { port, wsPort });

  const home = os.homedir();
  const constructedPath = getExpandedShellPath();

  const env: Record<string, string> = {
    ...userShellEnv,
    ...sanitizedProcessEnv(),
    // Ensure user shell env vars override (especially API keys)
    ...userShellEnv,
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    ZERONE: '1',
    ZERONE_WS_PORT: String(wsPort),
    ZERONE_DATA_DIR: resolveDataDirectory(),
    ZERONE_CRON_SHUTDOWN_TOKEN: cronShutdownToken,
    ZERONE_PREVIEW_REQUEST_CREDENTIAL: previewRequestCredential,
    ...(mainControlServer ? {
      ZERONE_MAIN_CONTROL_PORT: String(mainControlServer.port),
      ZERONE_MAIN_CONTROL_TOKEN: mainControlToken,
    } : {}),
    HOME: home,
    USERPROFILE: home,
    PATH: constructedPath,
    ZERONE_DEPLOYMENT_ID: deployment.id,
    ZERONE_DEPLOYMENT_FINGERPRINT: deployment.fingerprint,
  };
  delete env.AUTH_BACKEND_URL;
  delete env.AGENTS_API_URL;
  delete env.AUTH_TENANT;

  // Use Electron's utilityProcess to run the server in a child process
  // without spawning a separate Dock icon on macOS.
  const child = utilityProcess.fork(serverPath, [], {
    env,
    cwd: standaloneDir,
    stdio: 'pipe',
    serviceName: 'zerone-server',
  });

  child.stdout?.on('data', (data: Buffer) => {
    const msg = data.toString().trim();
    console.log(`[server] ${msg}`);
    serverErrors.push(msg);
  });

  child.stderr?.on('data', (data: Buffer) => {
    const msg = data.toString().trim();
    console.error(`[server:err] ${msg}`);
    serverErrors.push(msg);
  });

  child.on('exit', (code) => {
    mainDiagnosticLog.info('server-exited', { code });
    console.log(`Server process exited with code ${code}`);
    serverExited = true;
    serverExitCode = code;
    serverProcess = null;
    wsServerPort = null;
  });

  return child;
}

function getIconPath(): string {
  if (isDev) {
    return path.join(process.cwd(), 'build', 'icon.png');
  }
  if (process.platform === 'win32') {
    return path.join(process.resourcesPath, 'icon.ico');
  }
  if (process.platform === 'linux') {
    return path.join(process.resourcesPath, 'icon.png');
  }
  return path.join(process.resourcesPath, 'icon.icns');
}

const themeCachePath = path.join(app.getPath('userData'), 'theme-cache.json');

function getThemeMode(): 'light' | 'dark' {
  try {
    if (fs.existsSync(themeCachePath)) {
      const data = JSON.parse(fs.readFileSync(themeCachePath, 'utf-8'));
      if (data.mode === 'light') return 'light';
      if (data.mode === 'dark') return 'dark';
    }
  } catch { /* ignore */ }
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function getLoadingHtml(): string {
  const isDark = getThemeMode() === 'dark';
  const bg = isDark ? 'oklch(0.147 0.004 49.25)' : 'oklch(1 0 0)';
  const fg = isDark ? 'oklch(0.709 0.01 56.259)' : 'oklch(0.553 0.013 58.071)';
  const spinnerBg = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)';
  const spinnerFg = isDark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.4)';

  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: ${bg}; color: ${fg};
  }
  .container { text-align: center; }
  .spinner {
    width: 28px; height: 28px; margin: 0 auto 14px;
    border: 2.5px solid ${spinnerBg};
    border-top-color: ${spinnerFg};
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  p { font-size: 13px; opacity: 0.7; }
</style>
</head>
<body>
<div class="container">
  <div class="spinner"></div>
  <p>Starting Zerone...</p>
</div>
</body>
</html>`)}`;
}

function loadMainWindowBounds(): WindowSize & Partial<Pick<WindowBounds, 'x' | 'y'>> {
  try {
    const cachePath = path.join(app.getPath('userData'), 'main-window-size.json');
    if (!fs.existsSync(cachePath)) return DEFAULT_MAIN_WINDOW_SIZE;
    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as Partial<WindowBounds>;
    const display = screen.getPrimaryDisplay().workAreaSize;
    const size = normalizeWindowSize(
      saved,
      { width: 1100, height: 720 },
      { width: Math.max(1100, display.width), height: Math.max(720, display.height) },
    ) ?? DEFAULT_MAIN_WINDOW_SIZE;
    if (typeof saved.x !== 'number' || typeof saved.y !== 'number') return size;

    const bounds: WindowBounds = { ...size, x: saved.x, y: saved.y };
    const displays = screen.getAllDisplays().map(({ workArea }) => workArea);
    return isWindowBoundsVisible(bounds, displays) ? bounds : size;
  } catch {
    return DEFAULT_MAIN_WINDOW_SIZE;
  }
}

function saveMainWindowSize(window: BrowserWindow): void {
  if (window.isDestroyed() || window.isMaximized()) return;
  try {
    const { x, y, width, height } = window.getBounds();
    const cachePath = path.join(app.getPath('userData'), 'main-window-size.json');
    fs.writeFileSync(cachePath, JSON.stringify({ x, y, width, height }), 'utf-8');
  } catch {
    // A failed preference write should never affect the window lifecycle.
  }
}

function restoreMainWindowSize(window: BrowserWindow): void {
  const bounds = loadMainWindowBounds();
  if (bounds.x !== undefined && bounds.y !== undefined) {
    window.setBounds(bounds as Electron.Rectangle);
  } else {
    window.setSize(bounds.width, bounds.height);
  }
}

function createWindow(url?: string) {
  const savedBounds = loadMainWindowBounds();
  const windowOptions: Electron.BrowserWindowConstructorOptions = {
    width: savedBounds.width,
    height: savedBounds.height,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: getThemeMode() === 'dark' ? '#1a1a1a' : '#ffffff',
    icon: getIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      devTools: isDev,
      backgroundThrottling: false,
    },
  };

  if (savedBounds.x !== undefined && savedBounds.y !== undefined) {
    windowOptions.x = savedBounds.x;
    windowOptions.y = savedBounds.y;
  }

  if (process.platform === 'darwin') {
    windowOptions.titleBarStyle = 'hiddenInset';
    windowOptions.trafficLightPosition = { x: 16, y: 15 };
  } else if (process.platform === 'win32') {
    windowOptions.titleBarStyle = 'hidden';
  }

  mainWindow = new BrowserWindow(windowOptions);
  workspaceBrowser = new WorkspaceBrowser(mainWindow, () => serverPort,
    () => resolveWebSocketPort({ isDev, serverPort, wsServerPort }));
  restoreMainWindowSize(mainWindow);
  setUpdaterWindow(mainWindow);

  const scheduleMainWindowBoundsSave = () => {
    if (mainWindowSizeSaveTimer) clearTimeout(mainWindowSizeSaveTimer);
    mainWindowSizeSaveTimer = setTimeout(() => {
      if (mainWindow) saveMainWindowSize(mainWindow);
      mainWindowSizeSaveTimer = null;
    }, 250);
  };
  mainWindow.on('resize', scheduleMainWindowBoundsSave);
  mainWindow.on('move', scheduleMainWindowBoundsSave);

  mainWindow.webContents.on('before-input-event', (event, input) => {
    const isReloadShortcut = input.key === 'F5'
      || ((input.control || input.meta) && input.key.toLowerCase() === 'r');
    if (!isDev && isReloadShortcut) {
      event.preventDefault();
    }
  });

  registerMainRendererTerminalCleanup(mainWindow.webContents, terminalManager, logGpuDiagnostic);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.loadURL(url || getLoadingHtml());

  const developmentViewMenuItems: Electron.MenuItemConstructorOptions[] = isDev
    ? [
      { role: 'reload' as const },
      { role: 'forceReload' as const },
      {
        label: 'Toggle DevTools',
        click: () => {
          if (mainWindow?.webContents.isDevToolsOpened()) {
            mainWindow.webContents.closeDevTools();
          } else {
            mainWindow?.webContents.openDevTools({ mode: 'detach' });
          }
        },
      },
    ]
    : [];

  // Set up application menu.
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Zerone',
      submenu: [
        { role: 'about' as const },
        { type: 'separator' },
        { role: 'services' as const },
        { type: 'separator' },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' },
        { role: 'quit' as const },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        { role: 'pasteAndMatchStyle' as const },
        { role: 'delete' as const },
        { type: 'separator' },
        { role: 'selectAll' as const },
      ],
    },
    {
      label: 'View',
      submenu: [
        ...developmentViewMenuItems,
        ...(isDev ? [{ type: 'separator' as const }] : []),
        { role: 'resetZoom' as const },
        { role: 'zoomIn' as const },
        { role: 'zoomOut' as const },
        { type: 'separator' },
        { role: 'togglefullscreen' as const },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(menu);
  } else {
    Menu.setApplicationMenu(null);
  }

  if (isDev) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.on('hide', () => {
    clearPendingShutdownPrompt();
  });

  mainWindow.on('close', (e) => {
    saveMainWindowSize(mainWindow!);
    if (forceQuit) {
      return; // allow close
    }
    e.preventDefault();
    // Cancel any pending shutdown confirmation when hiding to tray so a later
    // tray quit never reuses a hidden stale prompt waiter, and notify renderer
    // to dismiss any lingering overlay immediately.
    clearPendingShutdownPrompt();
    mainWindow?.hide();
    if (shouldShowTrayCloseHint()) {
      new Notification({ title: t('tray.tooltip'), body: t('tray.closeHint') }).show();
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    shutdownPromptBroker.resendPending(sendShutdownPromptToWindow);
  });

  mainWindow.on('closed', () => {
    shutdownPromptBroker.cancelForWindowInvalidated();
    workspaceBrowser = null;
    if (mainWindowSizeSaveTimer) {
      clearTimeout(mainWindowSizeSaveTimer);
      mainWindowSizeSaveTimer = null;
    }
    if (!forceQuit) mainDiagnosticLog.warn('main-window-closed-unexpectedly');
    mainWindow = null;
  });
}

let previewWindow: BrowserWindow | null = null;

function createPreviewWindow(filePath: string, baseDir?: string, mode: 'file' | 'diff' = 'file', sessionId?: string) {
  const port = serverPort || (isDev ? 3000 : 3000);
  const params = new URLSearchParams({ path: filePath });
  if (baseDir) params.set('baseDir', baseDir);
  if (mode !== 'file') params.set('mode', mode);
  if (sessionId) params.set('session', sessionId);
  const url = `http://127.0.0.1:${port}/preview?${params.toString()}`;

  const fileName = filePath.split(/[\\/]/).pop() || filePath;

  if (previewWindow && !previewWindow.isDestroyed()) {
    previewWindow.webContents.send('preview:navigate', { filePath, baseDir: baseDir || undefined, mode, sessionId });
    if (previewWindow.isMinimized()) previewWindow.restore();
    return;
  }

  const savedBounds = (() => {
    try {
      const cachePath = path.join(app.getPath('userData'), 'preview-window-bounds.json');
      if (fs.existsSync(cachePath)) {
        return JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
      }
    } catch {}
    return null;
  })();

  const opts: Electron.BrowserWindowConstructorOptions = {
    width: savedBounds?.width ?? 760,
    height: savedBounds?.height ?? 820,
    minWidth: 400,
    minHeight: 300,
    backgroundColor: getThemeMode() === 'dark' ? '#1a1a1a' : '#ffffff',
    icon: getIconPath(),
    title: fileName,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  };

  if (savedBounds?.x != null && savedBounds?.y != null) {
    opts.x = savedBounds.x;
    opts.y = savedBounds.y;
  }

  if (process.platform === 'darwin') {
    opts.titleBarStyle = 'hiddenInset';
    opts.trafficLightPosition = { x: 16, y: 15 };
  }

  const win = new BrowserWindow(opts);
  previewWindow = win;
  win.loadURL(url);

  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: t('preview.unsavedChanges'),
      message: t('preview.discardChanges'),
      buttons: [t('preview.keepEditing'), t('preview.discard')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 1) event.preventDefault();
  });

  win.on('close', () => {
    try {
      const bounds = win.getBounds();
      const cachePath = path.join(app.getPath('userData'), 'preview-window-bounds.json');
      fs.writeFileSync(cachePath, JSON.stringify(bounds), 'utf-8');
    } catch {}
  });
  win.on('closed', () => { if (previewWindow === win) previewWindow = null; });

  win.webContents.setWindowOpenHandler(({ url: u }) => {
    shell.openExternal(u);
    return { action: 'deny' };
  });

  if (isDev) {
    win.webContents.openDevTools({ mode: 'detach' });
  }
}

// ── Single instance lock ──

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else {
      showOrRestoreWindow();
    }
    const url = commandLine.find((arg: string) => arg.startsWith('zerone://'));
    if (url) {
      handleProtocolUrl(url);
    }
  });
}

function handleProtocolUrl(url: string): void {
  if (usesMacDevWebAuth()) return;
  console.log('[main] Received authentication protocol callback');
  try {
    if (getDeploymentConfig().auth.mode !== 'casdoor') return;
  } catch {
    return;
  }
  if (!url.startsWith('zerone://auth/callback')) return;
  try {
    const parsed = new URL(url);
    const code = parsed.searchParams.get('code');
    const state = parsed.searchParams.get('state');
    if (code) {
      resolveOAuthCallback(code, state || '');
    }
  } catch (err) {
    console.error('[main] Failed to parse protocol URL:', err);
  }
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  handleProtocolUrl(url);
});

// ── App ready ──

app.whenReady().then(async () => {
  if (!gotTheLock) return;
  isAutoStartMode = autoStartManager.isAutoStartLaunch();
  installPreviewRequestInterceptor(session.defaultSession.webRequest, {
    port: () => serverPort,
    authenticated: () => getAuthState().status === 'authenticated',
    trustedWindowIds: () => [mainWindow, previewWindow].filter((window): window is BrowserWindow => !!window && !window.isDestroyed()).map(window => window.webContents.id),
    credential: previewRequestCredential,
  });
  try {
    await ensureMainControlServer();
  } catch (error) {
    console.warn('Failed to start desktop control service:', error);
  }
  mainDiagnosticLog.info('app-ready', { appVersion: app.getVersion(), platform: process.platform });
  try {
    initializeDeploymentConfig();
  } catch (error) {
    mainDiagnosticLog.error('deployment-config-invalid', error);
    dialog.showErrorBox(
      t('auth.deploymentErrorTitle'),
      t('auth.deploymentErrorBody'),
    );
    app.quit();
    return;
  }
  if (
    getDeploymentConfig().auth.mode === 'casdoor'
    && !usesMacDevWebAuth()
    && (process.platform === 'win32' || process.platform === 'darwin')
  ) {
    app.setAsDefaultProtocolClient('zerone');
  }
  try {
    ensureUserAgentsMd();
  } catch (error) {
    console.warn('Failed to install default user AGENTS.md:', error);
  }
  try {
    ensureMcpConfigExample();
  } catch (error) {
    console.warn('Failed to install MCP configuration example:', error);
  }
  try {
    ensureSkillExample();
  } catch (error) {
    console.warn('Failed to install skill example:', error);
  }
  logGpuDiagnostic('startup', {
    appVersion: app.getVersion(),
    platform: process.platform,
    chromeVersion: process.versions.chrome,
    electronVersion: process.versions.electron,
    gpuInfo: await app.getGPUInfo('basic').catch((error: unknown) => ({ error: String(error) })),
  });

  // Load user's full shell environment (API keys, PATH, etc.)
  if (isAutoStartMode) {
    loadUserShellEnv();
  } else {
    userShellEnv = loadUserShellEnv();
  }

  ensureTray();

  // Clear cache on version upgrade
  const currentVersion = app.getVersion();
  const versionFilePath = path.join(app.getPath('userData'), 'last-version.txt');
  try {
    const lastVersion = fs.existsSync(versionFilePath)
      ? fs.readFileSync(versionFilePath, 'utf-8').trim()
      : '';
    if (lastVersion && lastVersion !== currentVersion) {
      console.log(`Version changed from ${lastVersion} to ${currentVersion}, clearing cache...`);
      await session.defaultSession.clearCache();
      await session.defaultSession.clearStorageData({
        storages: ['cachestorage', 'serviceworkers'],
      });
      console.log('Cache cleared successfully');
    }
    fs.writeFileSync(versionFilePath, currentVersion, 'utf-8');
  } catch (err) {
    console.warn('Failed to check/clear version cache:', err);
  }

  // Set macOS Dock icon with dynamic dark mode support
  if (process.platform === 'darwin' && app.dock) {
    const isDark = nativeTheme.shouldUseDarkColors;
    const iconFile = isDark ? 'icon-dark.icns' : 'icon.icns';
    const iconPath = isDev
      ? path.join(process.cwd(), 'build', iconFile)
      : path.join(process.resourcesPath, iconFile);
    app.dock.setIcon(nativeImage.createFromPath(iconPath));
  }

  // Listen for system theme changes to update Dock icon
  nativeTheme.on('updated', () => {
    if (process.platform === 'darwin' && app.dock) {
      const isDark = nativeTheme.shouldUseDarkColors;
      const iconFile = isDark ? 'icon-dark.icns' : 'icon.icns';
      const iconPath = isDev
        ? path.join(process.cwd(), 'build', iconFile)
        : path.join(process.resourcesPath, iconFile);
      app.dock.setIcon(nativeImage.createFromPath(iconPath));
    }
  });

  ipcMain.handle('env:reload', () => {
    userShellEnv = loadUserShellEnv();
    return { ok: true, vars: Object.keys(userShellEnv).length };
  });

  ipcMain.handle('get-web-socket-port', () => resolveWebSocketPort({
    isDev,
    serverPort,
    wsServerPort,
  }));

  ipcMain.handle('preview:open', (_event: Electron.IpcMainInvokeEvent, filePath: string, baseDir?: string, mode?: 'file' | 'diff', sessionId?: string) => {
    const safeMode = mode === 'diff' ? 'diff' : 'file';
    createPreviewWindow(filePath, baseDir, safeMode, sessionId);
  });

  ipcMain.on('preview:is-open', (event) => {
    event.returnValue = previewWindow != null && !previewWindow.isDestroyed();
  });

  ipcMain.handle('shell:open-path', async (_event: Electron.IpcMainInvokeEvent, folderPath: string) => {
    try {
      return await shell.openPath(folderPath);
    } catch (err) {
      console.error('[main] shell:open-path failed:', err);
      return { error: String(err) };
    }
  });

  // Open URL in system default browser
  ipcMain.handle('shell:open-external', async (_event: Electron.IpcMainInvokeEvent, url: string) => {
    try {
      return await shell.openExternal(url);
    } catch (err) {
      console.error('[main] shell:open-external failed:', err);
      return { error: String(err) };
    }
  });

  // Bridge status IPC
  ipcMain.handle('bridge:is-active', async () => {
    return isBridgeActive();
  });

  // Auth IPC handlers
  ipcMain.handle('auth:logout', async () => {
    try {
      await handleLogout();
    } catch (err) {
      console.error('[main] auth:logout failed:', err);
    }
  });

  ipcMain.handle('auth:login', async (_event, value: unknown) => {
    const command = parseLoginCommand(value);
    if (!command) {
      return { status: 'signed_out', reason: 'auth_protocol_error' } satisfies AuthState;
    }
    try {
      return await startLogin(command);
    } catch (err) {
      console.error('[main] auth:login failed:', err);
      return { status: 'unavailable', reason: 'auth_temporarily_unavailable' } satisfies AuthState;
    }
  });

  ipcMain.handle('auth:get-state', () => getAuthState());
  ipcMain.handle('auth:get-account-sync-state', () => getAccountSyncStateSnapshot());
  ipcMain.handle('auth:retry-account-sync', () => retryTrustedAccountSync());

  ipcMain.handle('auth:get-login-presentation', async () => {
    return getLoginPresentation();
  });

  ipcMain.handle('auth:open-setup', async () => {
    const deployment = getDeploymentConfig();
    return shell.openExternal(`${deployment.hubUrl}/static/`);
  });

  ipcMain.handle('auth:get-user-info', async () => {
    try {
      if (authInitializationPromise) await authInitializationPromise;
      return getUserInfo();
    } catch (err) {
      console.error('[main] auth:get-user-info failed:', err);
      return null;
    }
  });

  ipcMain.handle('auth:get-access-token', async () => {
    try {
      return getAccessToken();
    } catch (err) {
      console.error('[main] auth:get-access-token failed:', err);
      return null;
    }
  });

  ipcMain.handle('agents:fetch', async (_event, apiPath: string) => {
    const { getAgentsApiUrl } = await import('./config');
    const { loadTokens, refreshAccessToken } = await import('./auth');
    const baseUrl = getAgentsApiUrl();
    try {
      return await requestAgentsApi(`${baseUrl}${apiPath}`, undefined, {
        loadTokens,
        refreshAccessToken,
        fetch,
        operation: 'provider-list',
        log: {
          info: (event, metadata) => mainDiagnosticLog.info(`agents-api.${event}`, metadata),
          warn: (event, metadata) => mainDiagnosticLog.warn(`agents-api.${event}`, metadata),
        },
      });
    } catch (err) {
      console.error('[main] agents:fetch failed:', err);
      return { ok: false, status: 0, data: null };
    }
  });

  ipcMain.handle('agents:reveal-provider-key', async (_event, providerId: number) => {
    if (!Number.isInteger(providerId) || providerId <= 0) {
      return { ok: false, status: 400, data: null };
    }

    const { getAgentsApiUrl } = await import('./config');
    const { loadTokens, refreshAccessToken } = await import('./auth');

    try {
      return await requestAgentsApi(
        `${getAgentsApiUrl()}/api/v1/admin/providers/${providerId}/reveal-key`,
        {
          method: 'POST',
        },
        {
          loadTokens,
          refreshAccessToken,
          fetch,
          operation: 'provider-key-reveal',
          log: {
            info: (event, metadata) => mainDiagnosticLog.info(`agents-api.${event}`, metadata),
            warn: (event, metadata) => mainDiagnosticLog.warn(`agents-api.${event}`, metadata),
          },
        },
      );
    } catch (err) {
      console.error('[main] agents:reveal-provider-key failed:', err);
      return { ok: false, status: 0, data: null };
    }
  });

  ipcMain.handle('auth:fetch-avatar', async (_event, url: string) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const buffer = await res.arrayBuffer();
      const contentType = res.headers.get('content-type') || 'image/jpeg';
      const base64 = Buffer.from(buffer).toString('base64');
      return `data:${contentType};base64,${base64}`;
    } catch (err) {
      console.error('[main] auth:fetch-avatar failed:', err);
      return null;
    }
  });

  // --- Theme IPC handlers ---
  const getThemeData = (): { mode: string; themeFamily: string } => {
    try {
      if (fs.existsSync(themeCachePath)) {
        const data = JSON.parse(fs.readFileSync(themeCachePath, 'utf-8'));
        const rawThemeFamily = data.themeFamily || 'default';
        const themeFamily = normalizeThemeFamilyId(rawThemeFamily) || 'default';
        if (themeFamily !== rawThemeFamily) {
          data.themeFamily = themeFamily;
          fs.writeFileSync(themeCachePath, JSON.stringify(data), 'utf-8');
        }
        return { mode: data.mode || 'system', themeFamily };
      }
    } catch { /* ignore */ }
    return { mode: 'system', themeFamily: 'default' };
  };

  ipcMain.on('theme:get-sync', (event) => {
    event.returnValue = getThemeData();
  });

  ipcMain.handle('theme:get', () => {
    return getThemeData();
  });

  ipcMain.on('theme:set', (_event, data: { mode?: string; themeFamily?: string }) => {
    try {
      let cache: Record<string, string> = {};
      if (fs.existsSync(themeCachePath)) {
        cache = JSON.parse(fs.readFileSync(themeCachePath, 'utf-8'));
      }
      if (data.mode) cache.mode = data.mode;
      if (data.themeFamily) cache.themeFamily = data.themeFamily;
      fs.writeFileSync(themeCachePath, JSON.stringify(cache), 'utf-8');
    } catch { /* ignore */ }
  });

  // --- Window control IPC handlers ---
  ipcMain.handle('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  });

  ipcMain.handle('window:maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
    }
  });

  ipcMain.handle('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });

  ipcMain.handle('window:is-maximized', () => {
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false;
  });

  // --- Global shortcut IPC handlers ---
  ipcMain.handle('shortcut:get', () => {
    return {
      accelerator: currentShortcut || getStoredShortcut(),
      isRegistered: currentShortcut ? globalShortcut.isRegistered(currentShortcut) : false,
    };
  });

  ipcMain.handle('shortcut:set', (_event, accelerator: string) => {
    const success = registerGlobalShortcut(accelerator);
    if (success) {
      persistShortcut(accelerator);
      return { success: true };
    }
    return { success: false, error: 'conflict' };
  });

  ipcMain.handle('shortcut:reset', () => {
    const success = registerGlobalShortcut(DEFAULT_SHORTCUT);
    if (success) {
      persistShortcut(DEFAULT_SHORTCUT);
      return { success: true, accelerator: DEFAULT_SHORTCUT };
    }
    return { success: false, accelerator: DEFAULT_SHORTCUT };
  });

  // --- Updater IPC handlers ---
  ipcMain.handle('updater:check', () => handleCheckForUpdates());
  ipcMain.handle('updater:is-enabled', () => getDeploymentConfig().updates.enabled);
  ipcMain.handle('updater:download', () => handleDownloadUpdate());
  ipcMain.handle('updater:install', () => {
    return shutdownCoordinator.requestShutdown({ source: 'updater:install', intent: 'update_install' });
  });
  ipcMain.handle('shutdown:get-pending', () => shutdownPromptBroker.getPending());
  ipcMain.handle('shutdown:respond', (_event, decision: import('../src/types/electron').ShutdownResponseDecision) => {
    shutdownPromptBroker.resolveConfirm(decision);
  });
  ipcMain.handle('shutdown:proceed-respond', (_event, payload: { promptId: string; shutdownId: string; choice: 'proceed' | 'cancel' }) => {
    shutdownPromptBroker.resolveProceed(payload);
  });
  ipcMain.handle('updater:get-status', () => getUpdaterStatus());

  // Native folder picker dialog
  ipcMain.handle('dialog:open-folder', async (_event, options?: { defaultPath?: string; title?: string }) => {
    if (!mainWindow) return { canceled: true, filePaths: [] };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: options?.title || 'Select a project folder',
      defaultPath: options?.defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return { canceled: result.canceled, filePaths: result.filePaths };
  });

  // --- Terminal IPC handlers ---
  terminalManager.setOnData((id, data) => {
    mainWindow?.webContents.send('terminal:data', { id, data });
  });

  terminalManager.setOnExit((id, code) => {
    mainWindow?.webContents.send('terminal:exit', { id, code });
  });

  ipcMain.handle('terminal:capabilities', async () => terminalManager.getCapabilities());

  ipcMain.handle('terminal:create', async (_event, value: unknown) => {
    const opts = parseTerminalCreatePayload(value);
    terminalManager.create(opts.id, {
      cwd: opts.cwd,
      cols: opts.cols,
      rows: opts.rows,
      shellEnv: userShellEnv,
    });
  });

  ipcMain.on('terminal:write', (_event, value: unknown) => {
    const payload = parseTerminalWritePayload(value);
    if (!payload) return;
    terminalManager.write(payload.id, payload.data);
  });

  ipcMain.handle('terminal:resize', async (_event, value: unknown) => {
    const payload = parseTerminalResizePayload(value);
    terminalManager.resize(payload.id, payload.cols, payload.rows);
  });

  ipcMain.handle('terminal:kill', async (_event, value: unknown) => {
    terminalManager.kill(parseTerminalId(value));
  });

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.on('focus', () => {
      mainWindow?.webContents.send('window:focus-state', true);
    });
    mainWindow.on('blur', () => {
      mainWindow?.webContents.send('window:focus-state', false);
    });
  }

  ipcMain.handle('notification:show', (_event, data: { title: string; body: string; sessionId: string }) => {
    if (isWindowForeground(mainWindow)) return;

    try {
      const notification = new Notification({
        title: data.title,
        body: data.body,
      });
      notification.on('click', () => {
        showOrRestoreWindow();
        setTimeout(() => {
          mainWindow?.webContents.send('notification:click', { sessionId: data.sessionId });
        }, 200);
      });
      notification.show();
    } catch (err) {
      console.error('[main] notification:show failed:', err);
    }
  });

  // --- End terminal IPC handlers ---

  // ── Auto-start IPC handlers ──
  ipcMain.handle('autostart:get', async () => {
    if (!app.isPackaged) {
      return { enabled: false, supported: false };
    }
    try {
      const enabled = await autoStartManager.isEnabled();
      return { enabled, supported: true };
    } catch {
      return { enabled: false, supported: false };
    }
  });

  ipcMain.handle('autostart:set', async (_event, enabled: boolean) => {
    try {
      if (enabled) {
        await autoStartManager.enable();
      } else {
        await autoStartManager.disable();
      }
      return { success: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { success: false, errorCode: message };
    }
  });

  // ── Power save blocker IPC handlers (reference-counted) ──
  ipcMain.handle('stream:power-blocker-start', (_event, sessionId: string) => {
    activeStreamSessions.add(sessionId);
    if (powerBlockerId === null) {
      powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
      systemDiagnosticLog.info('stream-power-blocker-started', { sessionId });
    }
  });

  ipcMain.handle('stream:power-blocker-stop', (_event, sessionId: string) => {
    activeStreamSessions.delete(sessionId);
    if (activeStreamSessions.size === 0 && powerBlockerId !== null) {
      powerSaveBlocker.stop(powerBlockerId);
      powerBlockerId = null;
      systemDiagnosticLog.info('stream-power-blocker-stopped', { sessionId });
    }
  });

  ipcMain.handle('power:app-activity-keepalive-set', (_event, enabled: boolean) => {
    setApplicationActivityKeepalive(enabled);
    return { success: true };
  });

  ipcMain.handle('power:get-power-source', () => ({
    onBatteryPower: powerMonitor.isOnBatteryPower(),
  }));

  ipcMain.handle('hardware-acceleration:get', () => ({
    // Return the saved preference, which may differ from the active value until restart.
    enabled: isHardwareAccelerationEnabled(),
    activeEnabled: hardwareAccelerationEnabled,
    restartSupported: app.isPackaged,
  }));

  ipcMain.handle('hardware-acceleration:set', (_event, enabled: boolean) => {
    try {
      fs.writeFileSync(hardwareAccelerationConfigPath, JSON.stringify({ enabled: enabled === true }), 'utf-8');
      logGpuDiagnostic('setting-changed', { enabled: enabled === true });
      return { success: true, restartRequired: true };
    } catch (error) {
      logGpuDiagnostic('setting-change-failed', { error: String(error) });
      return { success: false, restartRequired: true };
    }
  });

  ipcMain.handle('app:restart', () => {
    if (!app.isPackaged) {
      return { success: false, errorCode: 'development' };
    }
    logGpuDiagnostic('restart-requested');
    // Let Electron send the IPC reply before starting coordinated shutdown.
    setTimeout(() => {
      void shutdownCoordinator.requestShutdown({ source: 'app:restart', intent: 'restart' });
    }, 50);
    return { success: true };
  });

  // --- Register global shortcut ---
  const storedShortcut = getStoredShortcut();
  registerGlobalShortcut(storedShortcut);

  try {
    let port: number;

    if (isDev) {
      port = 3000;
      await waitForServer(port);
      markServerServiceReady(port);
      initialServerReady = true;
      void initializeAuthenticationAfterServerReady().catch((error) => {
        console.error('[main] Authentication initialization failed:', error);
      });
      await syncApplicationActivityKeepalive();
      if (!isAutoStartMode) {
        createWindow(`http://127.0.0.1:${port}`);
      }
    } else {
      const assertExclusiveStartup = () => assertExclusiveDesktopStorageStartup({
        packaged: app.isPackaged, ownsSingleInstanceLock: app.hasSingleInstanceLock(),
        serverRunning: !!serverProcess, customUserDataProfile: app.commandLine.hasSwitch('user-data-dir'),
      });
      // Complete storage upgrade before the server, scheduler or agents can start.
      while (true) {
        let stage = 'database-open-and-pre-schema-backup';
        try {
          assertExclusiveStartup();
          const directory = resolveDataDirectory();
          const db = getDb();
          stage = 'session-store-activation';
          const activation = await activateSessionStore(db, {
            backupParent: path.join(directory, 'backups'),
            legacyRoot: path.join(process.env.HOME ?? process.env.USERPROFILE ?? os.homedir(), '.agents', 'sessions'),
            assertExclusiveStartup,
          });
          mainDiagnosticLog.info('session-storage-upgrade-succeeded', { alreadyActive: activation.alreadyActive });
          break;
        } catch (error) {
          const failure = error as NodeJS.ErrnoException | null;
          mainDiagnosticLog.error('session-storage-upgrade-failed', error, {
            stage,
            code: failure?.code ?? null,
            syscall: failure?.syscall ?? null,
          });
          const result = await dialog.showMessageBox({ type: 'error', title: t('storageUpgrade.title'),
            message: t('storageUpgrade.failed'), detail: t('storageUpgrade.help'),
            buttons: [t('legacy.retry'), t('storageUpgrade.quit')], defaultId: 0, cancelId: 1 });
          if (result.response !== 0) { app.quit(); return; }
        }
      }
      port = await getPort();
      const wsPort = await getWebSocketPort();
      console.log(`Starting server on port ${port}...`);
      serverProcess = startServer(port, wsPort);
      serverPort = port;
      wsServerPort = wsPort;

      // Show window immediately with loading screen (skip in auto-start mode)
      if (!isAutoStartMode) {
        createWindow();
      }

      // Wait for server in background, then navigate to real URL
      await waitForServer(port);
      markServerServiceReady(port);
      initialServerReady = true;
      console.log('Server is ready');
      void initializeAuthenticationAfterServerReady().catch((error) => {
        console.error('[main] Authentication initialization failed:', error);
      });
      await syncApplicationActivityKeepalive();
      if (mainWindow && !isAutoStartMode) {
        mainWindow.loadURL(`http://127.0.0.1:${port}`);
      }

      if (isAutoStartMode) {
        ensureTray();
      }

      // Trigger bridge auto-start via explicit POST (only checks setting once)
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const http = require('http');
      const autoStartData = JSON.stringify({ action: 'auto-start' });
      const autoStartReq = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/bridge',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(autoStartData),
        },
      }, () => { });
      autoStartReq.on('error', () => { });
      autoStartReq.write(autoStartData);
      autoStartReq.end();

      // Initialize auto-updater after server is ready (health now guarantees DB init done)
      if (mainWindow) {
        const deployment = getDeploymentConfig();
        initAutoUpdater(mainWindow, {
          dbReady: true,
          updateUrl: deployment.updates.enabled ? deployment.updates.baseUrl : undefined,
        });
      }
    }

  } catch (err) {
    console.error('Failed to start:', err);
    dialog.showErrorBox(
      'Zerone - Failed to Start',
      `The internal server could not start.\n\n${err instanceof Error ? err.message : String(err)}\n\nPlease try restarting the application.`
    );
    app.quit();
  }
});

powerMonitor.on('suspend', () => {
  logPowerDiagnostic('suspend');
  void postCronPowerAction('suspend');
});

powerMonitor.on('resume', () => {
  logPowerDiagnostic('resume');
  void postCronPowerAction('resume');
});

function broadcastPowerSourceChanged(onBatteryPower: boolean): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send('power:source-changed', onBatteryPower);
  }
}

powerMonitor.on('on-ac', () => broadcastPowerSourceChanged(false));
powerMonitor.on('on-battery', () => broadcastPowerSourceChanged(true));

app.on('window-all-closed', () => {
  ensureTray();
});

app.on('activate', async () => {
  // The initial startup owns storage activation and server launch, including retries.
  if (!initialServerReady) return;
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
    return;
  }

  if (BrowserWindow.getAllWindows().length === 0) {
    try {
      if (!isDev && !serverProcess) {
        const port = await getPort();
        const wsPort = await getWebSocketPort();
        serverProcess = startServer(port, wsPort);
        // Show loading window immediately
        createWindow();
        await waitForServer(port);
        markServerServiceReady(port);
        wsServerPort = wsPort;
        void initializeAuthenticationAfterServerReady().catch((error) => {
          console.error('[main] Authentication initialization failed:', error);
        });
        const win = BrowserWindow.getAllWindows()[0];
        if (win) {
          win.loadURL(`http://127.0.0.1:${port}`);
        }
      } else {
        createWindow(`http://127.0.0.1:${serverPort || 3000}`);
      }

    } catch (err) {
      console.error('Failed to restart server:', err);
    }
  }
});

app.on('before-quit', (e) => {
  if (isQuitting || forceQuit || shutdownCoordinator.isExiting()) return;

  mainDiagnosticLog.info('app-quit-requested');
  e.preventDefault();
  void shutdownCoordinator.requestShutdown({ source: 'before-quit', intent: 'quit' });
});
