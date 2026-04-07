import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { BrowserWindow } from 'electron';
import type { UpdateStatusEvent } from '../src/types/electron';

autoUpdater.autoDownload = false;
autoUpdater.autoRunAppAfterInstall = true;

let win: BrowserWindow | null = null;
let isChecking = false;
const MIN_CHECK_INTERVAL = 5 * 1000; // 5 seconds
let lastCheckTime = 0;
const HOURLY_CHECK_INTERVAL = 60 * 60 * 1000; // 1 hour
let hourlyCheckTimer: NodeJS.Timeout | null = null;

function sendStatus(event: UpdateStatusEvent) {
  win?.webContents.send('updater:status', event);
}

export function initAutoUpdater(mainWindow: BrowserWindow) {
  win = mainWindow;

  console.log('[updater] Initializing...');
  console.log('[updater] Update feed URL from electron-builder.yml');
  console.log('[updater] autoUpdater.getFeedURL():', autoUpdater.getFeedURL?.() || 'not set');

  // Send initial status (including lastCheckTime) immediately
  sendStatus({ 
    status: 'idle', 
    lastCheckTime: lastCheckTime || null 
  });

  autoUpdater.on('checking-for-update', () => {
    isChecking = true;
    console.log('[updater] Checking for updates...');
    sendStatus({ status: 'checking', lastCheckTime });
  });

  autoUpdater.on('update-available', (info) => {
    isChecking = false;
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

  autoUpdater.on('update-not-available', () => {
    isChecking = false;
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
    console.error('[updater] ===== ERROR =====');
    console.error('[updater] Error message:', err.message);
    console.error('[updater] Error name:', err.name);
    console.error('[updater] Error stack:', err.stack);
    console.error('[updater] Current feedURL:', autoUpdater.getFeedURL?.() || 'unknown');
    console.error('[updater] ===================');
    sendStatus({ status: 'error', error: err.message, lastCheckTime });
  });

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

    console.log('[updater] Hourly check triggered');
    lastCheckTime = now;

    autoUpdater.checkForUpdates().catch((err) => {
      console.error('[updater] hourly check failed:', err.message);
    });
  }, HOURLY_CHECK_INTERVAL);

  console.log('[updater] Hourly auto-check enabled (interval: 1 hour)');
}

export function setUpdaterWindow(mainWindow: BrowserWindow) {
  win = mainWindow;
}

export async function handleCheckForUpdates(): Promise<unknown> {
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

  console.log('[updater] ===== handleCheckForUpdates =====');
  console.log('[updater] Feed URL:', autoUpdater.getFeedURL?.() || 'not set');
  console.log('[updater] App version:', app.getVersion());
  console.log('[updater] App is packaged:', app.isPackaged);
  console.log('[updater] Time since last check:', Math.round(timeSinceLastCheck / 1000), 'seconds');

  try {
    lastCheckTime = now;
    const result = await autoUpdater.checkForUpdates();
    console.log('[updater] Check completed successfully');
    console.log('[updater] Update available:', result?.updateInfo?.version || 'none');
    return result;
  } catch (err: unknown) {
    console.error('[updater] ===== CHECK FAILED =====');
    console.error('[updater] Error:', err instanceof Error ? err.message : String(err));
    console.error('[updater] Stack:', err instanceof Error ? err.stack : 'N/A');
    console.error('[updater] ===========================');
    throw err;
  }
}

export async function handleDownloadUpdate(): Promise<unknown> {
  return autoUpdater.downloadUpdate();
}

export async function handleQuitAndInstall(): Promise<void> {
  autoUpdater.quitAndInstall(true, true);
}

export function getUpdaterStatus(): UpdateStatusEvent {
  return {
    status: isChecking ? 'checking' : 'idle',
    lastCheckTime: lastCheckTime || null,
    info: undefined,
    progress: undefined,
    error: undefined,
  };
}

export function cleanupAutoUpdater() {
  if (hourlyCheckTimer) {
    clearInterval(hourlyCheckTimer);
    hourlyCheckTimer = null;
    console.log('[updater] Hourly check timer cleared');
  }
}