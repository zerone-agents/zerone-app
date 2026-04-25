import { app, BrowserWindow, nativeImage, dialog, session, utilityProcess, ipcMain, shell, Tray, Menu, nativeTheme, globalShortcut, screen } from 'electron';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import Module from 'module';
import { TerminalManager } from './terminal-manager';
import { trySilentAuth, startLogin, handleLogout } from './auth-startup';
import { resolveOAuthCallback } from './auth-window';
import { closeDb, getDb } from '../src/lib/db';
import { t } from './i18n';
import { initAutoUpdater, setUpdaterWindow, handleCheckForUpdates, handleDownloadUpdate, handleQuitAndInstall, getUpdaterStatus } from './updater';
import { CronScheduler } from './cron/scheduler';
import { SqliteCronStorage } from './cron/storage-sqlite';
import { registerCronIpcHandlers } from './ipc/cron-handlers';
import { AutoStartManager } from './auto-start';
import { executeCronHeadless } from './cron/headless-executor';

// In production, better-sqlite3 lives in extraResources (outside asar).
// Add its parent directory to Node's module search path so require() can find it.
if (app.isPackaged) {
  const resourcesDir = process.resourcesPath;
  const extraNodeModules = path.join(resourcesDir, 'node_modules');
  if (fs.existsSync(extraNodeModules)) {
    const prevPath = (process.env.NODE_PATH || '');
    process.env.NODE_PATH = prevPath
      ? `${extraNodeModules}${path.delimiter}${prevPath}`
      : extraNodeModules;
    (Module as { _initPaths: () => void })._initPaths();
  }
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.yione.app');
}

// Disable GPU hardware acceleration to prevent GPU-related crashes
app.disableHardwareAcceleration();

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
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('__NEXT_PRIVATE_') && value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

let mainWindow: BrowserWindow | null = null;
let serverProcess: Electron.UtilityProcess | null = null;
let serverPort: number | null = null;
let serverErrors: string[] = [];
let serverExited = false;
let serverExitCode: number | null = null;
let userShellEnv: Record<string, string> = {};
let isQuitting = false;
let tray: Tray | null = null;
let closeBehavior: 'quit' | 'minimize-to-tray' = 'quit';
let forceQuit = false;
const DEFAULT_SHORTCUT = process.platform === 'darwin' ? 'Control+`' : 'Alt+`';
let currentShortcut: string | null = null;
let cronScheduler: CronScheduler | null = null;

const terminalManager = new TerminalManager();

const isDev = !app.isPackaged;

const autoStartManager = new AutoStartManager();
const isAutoStartMode = autoStartManager.isAutoStartLaunch();

app.on('render-process-gone', (_event, details) => {
  console.error('[main] app render-process-gone:', JSON.stringify(details));
});
app.on('child-process-gone', (_event, details) => {
  console.error('[main] child-process-gone:', JSON.stringify(details));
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
 * Read close behavior from theme-cache.json (same storage as theme settings).
 * Returns 'quit' by default.
 */
function getCloseBehavior(): 'quit' | 'minimize-to-tray' {
  try {
    if (fs.existsSync(themeCachePath)) {
      const data = JSON.parse(fs.readFileSync(themeCachePath, 'utf-8'));
      if (data.closeBehavior === 'minimize-to-tray') return 'minimize-to-tray';
    }
  } catch { /* ignore */ }
  return 'quit' as const;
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
        forceQuit = true;
        if (mainWindow) {
          mainWindow.show();
        }
        await stopBridge();
        destroyTray();
        await killServer();
        app.quit();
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
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
  } else {
    createWindow(`http://127.0.0.1:${serverPort || 3000}`);
  }
}

/**
 * Verify that better_sqlite3.node in standalone resources is compatible
 * with this Electron runtime's ABI. If it was built for a different
 * Node.js ABI (e.g. system Node v22 ABI 127 vs Electron's ABI 143),
 * show a clear error instead of a cryptic MODULE_NOT_FOUND crash.
 */
function checkNativeModuleABI(): void {
  if (isDev) return; // Skip in dev mode

  const standaloneDir = path.join(process.resourcesPath, 'standalone');

  // Find better_sqlite3.node recursively
  function findNodeFile(dir: string): string | null {
    if (!fs.existsSync(dir)) return null;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = findNodeFile(fullPath);
        if (found) return found;
      } else if (entry.name === 'better_sqlite3.node') {
        return fullPath;
      }
    }
    return null;
  }

  const nodeFile = findNodeFile(path.join(standaloneDir, 'node_modules'));
  if (!nodeFile) {
    console.warn('[ABI check] better_sqlite3.node not found in standalone resources');
    return;
  }

  try {
    // Attempt to load the native module to verify ABI compatibility
    process.dlopen({ exports: {} } as NodeModule, nodeFile);
    console.log(`[ABI check] better_sqlite3.node ABI is compatible (${nodeFile})`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('NODE_MODULE_VERSION')) {
      console.error(`[ABI check] ABI mismatch detected: ${msg}`);
      dialog.showErrorBox(
        'Yi-One - Native Module ABI Mismatch',
        `The bundled better-sqlite3 native module was compiled for a different Node.js version.\n\n` +
        `${msg}\n\n` +
        `This usually means the build process did not correctly recompile native modules for Electron.\n` +
        `Please rebuild the application or report this issue.`
      );
      app.quit();
    } else {
      // Other load errors (missing dependencies, etc.) -- log but don't block
      console.warn(`[ABI check] Could not verify better_sqlite3.node: ${msg}`);
    }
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
    console.log(`Loaded ${Object.keys(env).length} env vars from user shell`);
    return env;
  } catch (err) {
    console.warn('Failed to load user shell env:', err);
    return {};
  }
}

/**
 * Build an expanded PATH that includes common locations for node, npm globals,
 * claude, nvm, homebrew, etc. Shared by the server launcher and install orchestrator.
 */
function getExpandedShellPath(): string {
  const home = os.homedir();
  const shellPath = userShellEnv.PATH || process.env.PATH || '';
  const sep = path.delimiter;

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const winExtra = [
      path.join(appData, 'npm'),
      path.join(localAppData, 'npm'),
      path.join(home, '.npm-global', 'bin'),
      path.join(home, '.local', 'bin'),
    ];
    const allParts = [shellPath, ...winExtra].join(sep).split(sep).filter(Boolean);
    return [...new Set(allParts)].join(sep);
  } else {
    const basePath = `/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`;
    const raw = `${basePath}:${home}/.npm-global/bin:${home}/.local/bin:${shellPath}`;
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

async function waitForServer(port: number, timeout = 30000): Promise<void> {
  const start = Date.now();
  let lastError = '';
  while (Date.now() - start < timeout) {
    // If the server process already exited, fail fast
    if (serverExited) {
      throw new Error(
        `Server process exited with code ${serverExitCode}.\n\n${serverErrors.join('\n')}`
      );
    }
    try {
      await new Promise<void>((resolve, reject) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const http = require('http');
        // Use options object with family:4 to force IPv4 — avoids Windows
        // IPv6 resolution issues where 127.0.0.1 may fail to connect.
        const req = http.get({
          hostname: '127.0.0.1',
          port,
          path: '/api/health',
          family: 4,
          timeout: 2000,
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
      await new Promise(r => setTimeout(r, 300));
    }
  }
  throw new Error(
    `Server startup timeout after ${timeout / 1000}s.\n\nLast health-check error: ${lastError}\n\n${serverErrors.length > 0 ? 'Server output:\n' + serverErrors.slice(-10).join('\n') : 'No server output captured.'}`
  );
}

function startServer(port: number): Electron.UtilityProcess {
  const standaloneDir = path.join(process.resourcesPath, 'standalone');
  const serverPath = path.join(standaloneDir, 'server.js');

  console.log(`Server path: ${serverPath}`);
  console.log(`Standalone dir: ${standaloneDir}`);

  serverErrors = [];
  serverExited = false;
  serverExitCode = null;

  const home = os.homedir();
  const constructedPath = getExpandedShellPath();

  const env: Record<string, string> = {
    ...userShellEnv,
    ...sanitizedProcessEnv(),
    // Ensure user shell env vars override (especially API keys)
    ...userShellEnv,
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    YIONE: '1',
    YIONE_DATA_DIR: path.join(home, '.yione'),
    HOME: home,
    USERPROFILE: home,
    PATH: constructedPath,
  };

  // Use Electron's utilityProcess to run the server in a child process
  // without spawning a separate Dock icon on macOS.
  const child = utilityProcess.fork(serverPath, [], {
    env,
    cwd: standaloneDir,
    stdio: 'pipe',
    serviceName: 'yione-server',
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
    console.log(`Server process exited with code ${code}`);
    serverExited = true;
    serverExitCode = code;
    serverProcess = null;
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
  <p>Starting Yi-One...</p>
</div>
</body>
</html>`)}`;
}

function createWindow(url?: string) {
  const windowOptions: Electron.BrowserWindowConstructorOptions = {
    width: 1280,
    height: 860,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: getThemeMode() === 'dark' ? '#1a1a1a' : '#ffffff',
    icon: getIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  };

  if (process.platform === 'darwin') {
    windowOptions.titleBarStyle = 'hiddenInset';
  } else if (process.platform === 'win32') {
    windowOptions.titleBarStyle = 'hidden';
    windowOptions.titleBarOverlay = {
      color: '#00000000',
      symbolColor: '#888888',
      height: 44,
    };
  }

  mainWindow = new BrowserWindow(windowOptions);
  setUpdaterWindow(mainWindow);

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.log('[main] render-process-gone:', JSON.stringify(details));
  });
  mainWindow.webContents.on('crashed', () => {
    console.log('[main] webContents crashed');
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.loadURL(url || getLoadingHtml());

  // Set up application menu with DevTools toggle
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Yi-One',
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
          }
        },
        { type: 'separator' },
        { role: 'resetZoom' as const },
        { role: 'zoomIn' as const },
        { role: 'zoomOut' as const },
        { type: 'separator' },
        { role: 'togglefullscreen' as const },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  if (isDev) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.on('close', (e) => {
    process.stderr.write('[main] mainWindow close event, forceQuit:' + forceQuit + ' isQuitting:' + isQuitting + ' closeBehavior:' + closeBehavior + '\n');
    if (forceQuit) {
      return; // allow close
    }
    if (closeBehavior === 'minimize-to-tray') {
      e.preventDefault();
      mainWindow.hide();
      return;
    }

    // 超过三秒还不关，就强制摧毁窗口
    setTimeout(() => {
      if (!mainWindow.isDestroyed()) {
        process.stderr.write('[main] close timeout — forcing destroy (renderer may have blocked via beforeunload)\n');
        mainWindow.destroy();
      }
    }, 3000);
  });

  mainWindow.on('closed', () => {
    process.stderr.write('[main] mainWindow closed event (should not reach here if close prevented)\n');
    mainWindow = null;
  });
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
    const url = commandLine.find((arg: string) => arg.startsWith('yi-one://'));
    if (url) {
      handleProtocolUrl(url);
    }
  });
}

function handleProtocolUrl(url: string): void {
  console.log('[main] Received protocol URL:', url);
  if (!url.startsWith('yi-one://auth/callback')) return;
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

// ── Protocol registration ──

if (process.platform === 'win32') {
  app.setAsDefaultProtocolClient('yi-one');
} else if (process.platform === 'darwin') {
  app.setAsDefaultProtocolClient('yi-one');
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  handleProtocolUrl(url);
});

// ── App ready ──

app.whenReady().then(async () => {
  // Load user's full shell environment (API keys, PATH, etc.)
  if (isAutoStartMode) {
    loadUserShellEnv().then(env => { userShellEnv = env; });
  } else {
    userShellEnv = loadUserShellEnv();
  }

  // Verify native module ABI compatibility before starting the server
  checkNativeModuleABI();

  {
    const cronStorage = new SqliteCronStorage(getDb());
    cronScheduler = new CronScheduler({
      storage: cronStorage,
      onFire: async (task) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('cron:fire', task);
        } else {
          console.warn('[cron] Task', task.id, 'fired in headless mode');
          await executeCronHeadless(task, serverPort);
        }
      },
    });
    registerCronIpcHandlers(cronStorage);
    cronScheduler.start();
  }

  // Load close behavior from persisted settings
  closeBehavior = getCloseBehavior();
  if (closeBehavior === 'minimize-to-tray') {
    ensureTray();
  }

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

  // Open a folder in the system file manager (Finder / Explorer)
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

  ipcMain.handle('auth:login', async () => {
    try {
      const result = await startLogin();
      if (result.success && result.user) {
        const { getUserInfo } = await import('./auth');
        return getUserInfo();
      }
      return null;
    } catch (err) {
      console.error('[main] auth:login failed:', err);
      return null;
    }
  });

  ipcMain.handle('auth:get-user-info', async () => {
    try {
      const { getUserInfo } = await import('./auth');
      return getUserInfo();
    } catch (err) {
      console.error('[main] auth:get-user-info failed:', err);
      return null;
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
        return { mode: data.mode || 'system', themeFamily: data.themeFamily || 'default' };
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

  // --- Close behavior IPC handlers ---
  ipcMain.handle('window:get-close-behavior', () => {
    return closeBehavior;
  });

  ipcMain.handle('window:set-close-behavior', async (_event, behavior: string) => {
    if (behavior !== 'quit' && behavior !== 'minimize-to-tray') return;
    closeBehavior = behavior;
    try {
      let cache: Record<string, string> = {};
      if (fs.existsSync(themeCachePath)) {
        cache = JSON.parse(fs.readFileSync(themeCachePath, 'utf-8'));
      }
      cache.closeBehavior = behavior;
      fs.writeFileSync(themeCachePath, JSON.stringify(cache), 'utf-8');
    } catch { /* ignore */ }
    if (behavior === 'minimize-to-tray') {
      ensureTray();
    } else {
      const bridgeActive = await isBridgeActive();
      if (!bridgeActive) {
        destroyTray();
      }
    }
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
  ipcMain.handle('updater:download', () => handleDownloadUpdate());
  ipcMain.handle('updater:install', () => {
    forceQuit = true;
    return handleQuitAndInstall();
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

  ipcMain.handle('terminal:create', async (_event, opts: { id: string; cwd: string; cols: number; rows: number }) => {
    terminalManager.create(opts.id, {
      cwd: opts.cwd,
      cols: opts.cols,
      rows: opts.rows,
      env: userShellEnv,
    });
  });

  ipcMain.on('terminal:write', (_event, data: { id: string; data: string }) => {
    terminalManager.write(data.id, data.data);
  });

  ipcMain.handle('terminal:resize', async (_event, data: { id: string; cols: number; rows: number }) => {
    terminalManager.resize(data.id, data.cols, data.rows);
  });

  ipcMain.handle('terminal:kill', async (_event, id: string) => {
    terminalManager.kill(id);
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

  // --- Register global shortcut ---
  const storedShortcut = getStoredShortcut();
  registerGlobalShortcut(storedShortcut);

  // --- Authentication check ---
  console.log('[main] Checking authentication...');
  trySilentAuth().then((authResult) => {
    if (authResult.success) {
      console.log('[main] Authentication restored, user:', authResult.user?.username);
    } else {
      console.log('[main] No authentication, reason:', authResult.reason);
    }
    // Notify renderer that auth initialization is complete
    mainWindow?.webContents.send('auth:initialized', authResult.success);
  }).catch((err) => {
    console.error('[main] Silent auth failed:', err);
    mainWindow?.webContents.send('auth:initialized', false);
  });
  // --- End authentication check ---

  try {
    let port: number;

    if (isDev) {
      port = 3000;
      console.log(`Dev mode: connecting to http://127.0.0.1:${port}`);
      serverPort = port;
      if (!isAutoStartMode) {
        createWindow(`http://127.0.0.1:${port}`);
        console.log('[main] createWindow returned, mainWindow exists:', !!mainWindow);
      }
    } else {
      port = await getPort();
      console.log(`Starting server on port ${port}...`);
      serverProcess = startServer(port);
      serverPort = port;

      // Show window immediately with loading screen (skip in auto-start mode)
      if (!isAutoStartMode) {
        createWindow();
      }

      // Wait for server in background, then navigate to real URL
      await waitForServer(port);
      console.log('Server is ready');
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

      // Initialize auto-updater after server is ready
      if (mainWindow) {
        initAutoUpdater(mainWindow);
      }
    }

  } catch (err) {
    console.error('Failed to start:', err);
    dialog.showErrorBox(
      'Yi-One - Failed to Start',
      `The internal server could not start.\n\n${err instanceof Error ? err.message : String(err)}\n\nPlease try restarting the application.`
    );
    app.quit();
  }
});

app.on('window-all-closed', async () => {
  process.stderr.write('[main] window-all-closed fired, closeBehavior: ' + closeBehavior + '\n');
  cronScheduler?.stop();

  if (isAutoStartMode) {
    ensureTray();
    return;
  }

  const bridgeActive = await isBridgeActive();

  if (bridgeActive || closeBehavior === 'minimize-to-tray') {
    ensureTray();
    return;
  }

  destroyTray();
  await killServer();
  app.quit();
});

app.on('activate', async () => {
  // Only destroy tray if we're in bridge-only mode (no minimize-to-tray)
  if (closeBehavior !== 'minimize-to-tray') {
    destroyTray();
  }

  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
    cronScheduler?.start();
    return;
  }

  if (BrowserWindow.getAllWindows().length === 0) {
    try {
      if (!isDev && !serverProcess) {
        const port = await getPort();
        serverProcess = startServer(port);
        // Show loading window immediately
        createWindow();
        await waitForServer(port);
        serverPort = port;
        const win = BrowserWindow.getAllWindows()[0];
        if (win) {
          win.loadURL(`http://127.0.0.1:${port}`);
        }
      } else {
        createWindow(`http://127.0.0.1:${serverPort || 3000}`);
      }
      cronScheduler?.start();

    } catch (err) {
      console.error('Failed to restart server:', err);
    }
  }
});

app.on('before-quit', async (e) => {
  if (isQuitting) return;

  process.stderr.write('[main] before-quit fired, isQuitting: ' + isQuitting + ' forceQuit: ' + forceQuit + '\n');
  e.preventDefault();
  forceQuit = true;
  isQuitting = true;
  globalShortcut.unregisterAll();
  terminalManager.killAll();
  cronScheduler?.stop();
  cronScheduler = null;

  destroyTray();

  if (serverProcess) {
    try {
      await stopBridge();
      await killServer();
    } catch { /* ensure quit proceeds */ }
  }

  closeDb();
  app.exit(0);
});
