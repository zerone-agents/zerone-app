/**
 * Global type declarations for the Electron preload API.
 * Exposed via contextBridge.exposeInMainWorld('electronAPI', ...) in electron/preload.ts.
 */

import type { TerminalCapabilities } from '../../electron/pty-loader';

interface ElectronInstallAPI {
  checkPrerequisites: () => Promise<{
    platform?: string;
  }>;
  start: () => Promise<void>;
  cancel: () => Promise<void>;
  getLogs: () => Promise<string[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onProgress: (callback: (data: any) => void) => () => void;
}

export interface UpdateStatusEvent {
  status: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
  info?: {
    version: string;
    releaseNotes?: string | { version: string; note: string | null }[] | null;
    releaseName?: string | null;
    releaseDate?: string;
  };
  progress?: {
    percent: number;
    bytesPerSecond: number;
    transferred: number;
    total: number;
  };
  error?: string;
  lastCheckTime?: number | null;
}

export interface ElectronUpdaterAPI {
  isEnabled: () => Promise<boolean>;
  checkForUpdates: () => Promise<unknown>;
  downloadUpdate: () => Promise<unknown>;
  quitAndInstall: () => Promise<void>;
  getStatus: () => Promise<UpdateStatusEvent>;
  onStatus: (callback: (data: UpdateStatusEvent) => void) => () => void;
}

interface ElectronTerminalAPI {
  create: (opts: { id: string; cwd: string; cols: number; rows: number }) => Promise<void>;
  write: (id: string, data: string) => void;
  resize: (id: string, cols: number, rows: number) => Promise<void>;
  kill: (id: string) => Promise<void>;
  getCapabilities: () => Promise<TerminalCapabilities>;
  onData: (callback: (data: { id: string; data: string }) => void) => () => void;
  onExit: (callback: (data: { id: string; code: number }) => void) => () => void;
}

interface ElectronThemeAPI {
  get: () => { mode: string; themeFamily: string };
  set: (data: { mode?: string; themeFamily?: string }) => void;
}

interface ElectronWindowAPI {
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onFocusState: (callback: (focused: boolean) => void) => () => void;
}

interface ElectronShortcutAPI {
  get: () => Promise<{ accelerator: string; isRegistered: boolean }>;
  set: (accelerator: string) => Promise<{ success: boolean; error?: string }>;
  reset: () => Promise<{ success: boolean; accelerator: string }>;
  onFocusInput: (callback: () => void) => () => void;
}

interface ElectronCronAPI {
  list: () => Promise<import('./index').CronTask[]>;
  create: (params: import('./index').CreateCronTaskParams) => Promise<string>;
  delete: (id: string) => Promise<void>;
  getExecutions: (cronTaskId: string, limit?: number, offset?: number) => Promise<import('./index').CronExecution[]>;
  getExecution: (executionId: string) => Promise<import('./index').CronExecution | undefined>;
  onFire: (callback: (task: import('./index').CronTask) => void) => () => void;
  onChanged: (callback: () => void) => () => void;
}

interface ElectronAutoStartAPI {
  get: () => Promise<{ enabled: boolean; supported: boolean }>;
  set: (enabled: boolean) => Promise<{ success: boolean; errorCode?: string }>;
}

interface ElectronStreamAPI {
  powerBlockerStart: (sessionId: string) => Promise<void>;
  powerBlockerStop: (sessionId: string) => Promise<void>;
}

interface ElectronPowerAPI {
  setApplicationActivityKeepalive: (enabled: boolean) => Promise<{ success: boolean }>;
  getPowerSource: () => Promise<{ onBatteryPower: boolean }>;
  onPowerSourceChanged: (callback: (onBatteryPower: boolean) => void) => () => void;
}

interface ElectronHardwareAccelerationAPI {
  get: () => Promise<{ enabled: boolean; activeEnabled: boolean; restartSupported: boolean }>;
  set: (enabled: boolean) => Promise<{ success: boolean; restartRequired: boolean }>;
}

interface ElectronAppAPI {
  restart: () => Promise<{ success: boolean; errorCode?: string }>;
}

export interface ShutdownCandidateItem {
  processId: string;
  sessionId: string;
  generationId: string;
  title: string;
  originKind: string | null;
  eligibleForAutoResume: boolean;
  blockReason: string | null;
}

export interface ShutdownPromptPayload {
  promptId: string;
  shutdownId: string;
  intent: 'quit' | 'restart' | 'update_install';
  fromVersion: string;
  defaultSelectSafe: boolean;
  autoResumeAvailable?: boolean;
  candidates: ShutdownCandidateItem[];
}

export interface ShutdownProceedPromptPayload {
  promptId: string;
  shutdownId: string;
  intent: 'quit' | 'restart' | 'update_install';
}

export interface ShutdownResponseDecision {
  promptId: string;
  shutdownId: string;
  action: 'confirm' | 'cancel';
  approvedKeys: Array<{ processId: string; sessionId: string; generationId: string }>;
  vetoedKeys: Array<{ processId: string; sessionId: string; generationId: string }>;
  allowAutoResume: boolean;
}

export type ShutdownPendingPrompt =
  | { kind: 'confirm'; payload: ShutdownPromptPayload }
  | { kind: 'proceed'; payload: ShutdownProceedPromptPayload };

export interface ElectronShutdownAPI {
  getPending: () => Promise<ShutdownPendingPrompt | null>;
  onPrompt: (callback: (payload: ShutdownPromptPayload) => void) => () => void;
  onProceedPrompt: (callback: (payload: ShutdownProceedPromptPayload) => void) => () => void;
  onClear?: (callback: () => void) => () => void;
  respond: (decision: ShutdownResponseDecision) => Promise<void>;
  respondProceed: (payload: { promptId: string; shutdownId: string; choice: 'proceed' | 'cancel' }) => Promise<void>;
}

interface ElectronNotificationAPI {
  show: (data: { title: string; body: string; sessionId: string }) => Promise<void>;
  onClick: (callback: (data: { sessionId: string }) => void) => () => void;
}

interface ElectronAPI {
  env?: {
    reload: () => Promise<{ ok: boolean; vars: number }>;
    getWebSocketPort: () => Promise<number>;
  };
  versions: {
    electron: string;
    node: string;
    chrome: string;
    platform: string;
  };
  shell: {
    openPath: (path: string) => Promise<string>;
    openExternal: (url: string) => Promise<void>;
  };
  dialog: {
    openFolder: (options?: {
      defaultPath?: string;
      title?: string;
    }) => Promise<{ canceled: boolean; filePaths: string[] }>;
  };
  preview: {
    open: (filePath: string, baseDir?: string, mode?: 'file' | 'diff', sessionId?: string) => Promise<void>;
    isOpen: () => boolean;
    onNavigate: (callback: (data: { filePath: string; baseDir?: string; mode?: 'file' | 'diff'; sessionId?: string }) => void) => () => void;
  };
  install: ElectronInstallAPI;
  updater?: ElectronUpdaterAPI;
  bridge?: {
    isActive: () => Promise<boolean>;
  };
  agents?: {
    fetch: (path: string) => Promise<{ ok: boolean; status: number; data: unknown }>;
    revealProviderKey: (providerId: number) => Promise<{ ok: boolean; status: number; data: unknown }>;
  };
  auth?: {
    logout: () => Promise<void>;
    login: (command: import('./index').LoginCommand) => Promise<import('./index').AuthState>;
    getState: () => Promise<import('./index').AuthState>;
    getAccountSyncState?: () => Promise<import('./index').AuthAccountSyncStateSnapshot>;
    retryAccountSync?: () => Promise<import('./index').AuthAccountSyncStateSnapshot>;
    getLoginPresentation: () => Promise<import('./index').LoginPresentation>;
    openSetup: () => Promise<void>;
    getUserInfo: () => Promise<import('./index').UserInfo | null>;
    getAccessToken: () => Promise<string | null>;
    fetchAvatar: (url: string) => Promise<string | null>;
    onStateChanged: (callback: (state: import('./index').AuthState) => void) => () => void;
    onAccountSyncSettled?: (callback: (state: import('./index').AuthAccountSyncSettled) => void) => () => void;
  };
  browser?: import('../lib/workspace/browser-api').WorkspaceBrowserAPI;
  terminal?: ElectronTerminalAPI;
  theme?: ElectronThemeAPI;
  window?: ElectronWindowAPI;
  notification?: ElectronNotificationAPI;
  shortcut?: ElectronShortcutAPI;
  cron?: ElectronCronAPI;
  autoStart?: ElectronAutoStartAPI;
  stream?: ElectronStreamAPI;
  power?: ElectronPowerAPI;
  hardwareAcceleration?: ElectronHardwareAccelerationAPI;
  app?: ElectronAppAPI;
  shutdown?: ElectronShutdownAPI;
}

declare global {
  interface GlobalThis {
    window: Window & typeof globalThis;
  }

  interface Window {
    readonly electronAPI?: ElectronAPI;
  }
}

export {};
