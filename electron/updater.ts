import { autoUpdater } from 'electron-updater';
import type { BrowserWindow } from 'electron';
import type { UpdateStatusEvent } from '../src/types/electron';

autoUpdater.autoDownload = false;
autoUpdater.autoRunAppAfterInstall = true;

let win: BrowserWindow | null = null;
let isChecking = false;

const UPDATE_SERVER_URL = process.env.YIONE_UPDATE_SERVER_URL || 'https://update.yione.app';

function sendStatus(event: UpdateStatusEvent) {
  win?.webContents.send('updater:status', event);
}

export function initAutoUpdater(mainWindow: BrowserWindow) {
  win = mainWindow;

  autoUpdater.setFeedURL({
    provider: 'generic',
    url: `${UPDATE_SERVER_URL}/updates`,
  });

  autoUpdater.on('checking-for-update', () => {
    isChecking = true;
    sendStatus({ status: 'checking' });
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
    });
  });

  autoUpdater.on('update-not-available', () => {
    isChecking = false;
    sendStatus({ status: 'not-available' });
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
    });
  });

  autoUpdater.on('error', (err) => {
    isChecking = false;
    console.error('[updater] error:', err.message);
    sendStatus({ status: 'error', error: err.message });
  });

  autoUpdater.checkForUpdates().catch((err) => {
    console.error('[updater] initial check failed:', err.message);
  });
}

export function setUpdaterWindow(mainWindow: BrowserWindow) {
  win = mainWindow;
}

export async function handleCheckForUpdates(): Promise<unknown> {
  if (isChecking) return null;
  return autoUpdater.checkForUpdates();
}

export async function handleDownloadUpdate(): Promise<unknown> {
  return autoUpdater.downloadUpdate();
}

export async function handleQuitAndInstall(): Promise<void> {
  autoUpdater.quitAndInstall();
}