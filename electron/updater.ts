import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { BrowserWindow } from 'electron';
import type { UpdateStatusEvent } from '../src/types/electron';
import {
  shouldRetry,
  MAX_DOWNLOAD_RETRIES,
  RETRY_DELAY_MS,
} from '../src/lib/update-retry';
import { UPDATE_HOP, decideNextFeed } from '../src/lib/update-hop';
import { createDiagnosticLogger } from '../src/lib/diagnostic-log';

autoUpdater.autoDownload = true;
autoUpdater.autoRunAppAfterInstall = true;
autoUpdater.logger = null;

let win: BrowserWindow | null = null;
let updaterEnabled = false;
let isChecking = false;
const MIN_CHECK_INTERVAL = 5 * 1000; // 5 seconds
let lastCheckTime = 0;
const HOURLY_CHECK_INTERVAL = 60 * 60 * 1000; // 1 hour
let hourlyCheckTimer: NodeJS.Timeout | null = null;
let checkTrigger: 'startup' | 'hourly' | 'manual' = 'startup';
const diagnosticLog = createDiagnosticLogger({ source: 'main' });

// Download retry state — only download-phase errors are retried silently.
let hasUpdateAvailable = false;
let downloadRetryCount = 0;

let lastStatusEvent: UpdateStatusEvent = { status: 'idle', lastCheckTime: null };

function sendStatus(event: UpdateStatusEvent) {
  lastStatusEvent = event;
  win?.webContents.send('updater:status', event);
}

export function initAutoUpdater(
  mainWindow: BrowserWindow,
  opts: { dbReady?: boolean; updateUrl?: string } = {},
) {
  win = mainWindow;
  updaterEnabled = Boolean(opts.updateUrl);

  if (!updaterEnabled || !opts.updateUrl) {
    diagnosticLog.info('updater.disabled');
    return;
  }

  autoUpdater.setFeedURL({ provider: 'generic', url: opts.updateUrl });

  diagnosticLog.info('updater.initialized', { currentVersion: app.getVersion() });

  // Send initial status (including lastCheckTime) immediately
  sendStatus({ 
    status: 'idle', 
    lastCheckTime: lastCheckTime || null 
  });

  autoUpdater.on('checking-for-update', () => {
    isChecking = true;
    diagnosticLog.info('updater.check-started', {
      trigger: checkTrigger,
      currentVersion: app.getVersion(),
    });
    sendStatus({ status: 'checking', lastCheckTime });
  });

  autoUpdater.on('update-available', (info) => {
    isChecking = false;
    hasUpdateAvailable = true;
    downloadRetryCount = 0;
    diagnosticLog.info('updater.check-completed', {
      trigger: checkTrigger,
      currentVersion: app.getVersion(),
      latestVersion: info.version,
      updateAvailable: true,
    });
    sendStatus({
      status: 'available',
      info: {
        version: info.version,
        releaseNotes: info.releaseNotes,
        releaseName: info.releaseName,
        releaseDate: info.releaseDate,
      },
      lastCheckTime,
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    isChecking = false;
    diagnosticLog.info('updater.check-completed', {
      trigger: checkTrigger,
      currentVersion: app.getVersion(),
      latestVersion: info.version,
      updateAvailable: false,
    });
    sendStatus({ status: 'not-available', lastCheckTime });
  });

  autoUpdater.on('download-progress', (progress) => {
    sendStatus({
      status: 'downloading',
      progress: {
        percent: progress.percent,
        bytesPerSecond: progress.bytesPerSecond,
        transferred: progress.transferred,
        total: progress.total,
      },
      lastCheckTime,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    hasUpdateAvailable = false;
    downloadRetryCount = 0;
    diagnosticLog.info('updater.download-completed', { version: info.version });
    sendStatus({
      status: 'downloaded',
      info: {
        version: info.version,
        releaseNotes: info.releaseNotes,
        releaseName: info.releaseName,
        releaseDate: info.releaseDate,
      },
      lastCheckTime,
    });
  });

  autoUpdater.on('error', (err) => {
    isChecking = false;
    diagnosticLog.error('updater.check-failed', err, {
      trigger: checkTrigger,
      currentVersion: app.getVersion(),
    });

    if (shouldRetry(hasUpdateAvailable, downloadRetryCount, MAX_DOWNLOAD_RETRIES)) {
      downloadRetryCount += 1;
      console.log(
        `[updater] Download failed — retrying ${downloadRetryCount}/${MAX_DOWNLOAD_RETRIES} in ${RETRY_DELAY_MS / 1000}s (silent)`,
      );
      setTimeout(() => {
        autoUpdater.downloadUpdate().catch((retryErr) => {
          console.error('[updater] Retry attempt failed:', retryErr.message);
        });
      }, RETRY_DELAY_MS);
      return;
    }

    sendStatus({ status: 'error', error: err.message, lastCheckTime });
  });

  const nextFeed = decideNextFeed(app.getVersion(), opts.dbReady === true, UPDATE_HOP);
  if (nextFeed) {
    autoUpdater.setFeedURL({ provider: 'generic', url: nextFeed });
    console.log(`[updater] Hop floor reached — switched to next feed: ${nextFeed}`);
  }

  checkTrigger = 'startup';
  autoUpdater.checkForUpdates().catch((err) => {
    console.error('[updater] initial check failed:', err.message);
  });

  // Hourly auto-check
  hourlyCheckTimer = setInterval(() => {
    const now = Date.now();
    const timeSinceLastCheck = now - lastCheckTime;

    if (timeSinceLastCheck < MIN_CHECK_INTERVAL) {
      console.log('[updater] Hourly check skipped (throttled)');
      return;
    }

    lastCheckTime = now;
    checkTrigger = 'hourly';

    autoUpdater.checkForUpdates().catch((err) => {
      console.error('[updater] hourly check failed:', err.message);
    });
  }, HOURLY_CHECK_INTERVAL);

}

export function setUpdaterWindow(mainWindow: BrowserWindow) {
  win = mainWindow;
}

export async function handleCheckForUpdates(): Promise<unknown> {
  if (!updaterEnabled) return null;
  if (isChecking) {
    console.log('[updater] Check already in progress, skipping');
    return null;
  }

  const now = Date.now();
  const timeSinceLastCheck = now - lastCheckTime;
  
  if (lastCheckTime > 0 && timeSinceLastCheck < MIN_CHECK_INTERVAL) {
    const waitTime = Math.ceil((MIN_CHECK_INTERVAL - timeSinceLastCheck) / 1000);
    const message = `Please wait ${waitTime}s`;
    console.log('[updater] Throttled:', message);
    sendStatus({ status: 'error', error: message, lastCheckTime });
    return null;
  }

  try {
    lastCheckTime = now;
    checkTrigger = 'manual';
    const result = await autoUpdater.checkForUpdates();
    return result;
  } catch (err: unknown) {
    throw err;
  }
}

export async function handleDownloadUpdate(): Promise<unknown> {
  if (!updaterEnabled) return null;
  return autoUpdater.downloadUpdate();
}

export async function handleQuitAndInstall(): Promise<void> {
  if (!updaterEnabled) return;
  autoUpdater.quitAndInstall(true, true);
}

export function getUpdaterStatus(): UpdateStatusEvent {
  return lastStatusEvent;
}

export function cleanupAutoUpdater() {
  if (hourlyCheckTimer) {
    clearInterval(hourlyCheckTimer);
    hourlyCheckTimer = null;
    console.log('[updater] Hourly check timer cleared');
  }
}
