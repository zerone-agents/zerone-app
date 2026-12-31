import type { BrowserCommand, BrowserEvent, BrowserTarget, WorkspaceBrowserAPI } from '../src/lib/workspace/browser-api';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  versions: {
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
    platform: process.platform,
  },
  shell: {
    openPath: (folderPath: string) => ipcRenderer.invoke('shell:open-path', folderPath),
    openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url),
  },
  dialog: {
    openFolder: (options?: { defaultPath?: string; title?: string }) =>
      ipcRenderer.invoke('dialog:open-folder', options),
  },
  browser: {
    send: (target: BrowserTarget, command: BrowserCommand) =>
      ipcRenderer.send('workspace-browser:command', target, command),
    clearSession: (sessionId: string) => ipcRenderer.send('workspace-browser:clear', sessionId),
    capture: (target: BrowserTarget) => ipcRenderer.invoke('workspace-browser:capture', target),
    onEvent: (callback: (data: BrowserEvent) => void) => {
      const listener = (_event: unknown, data: BrowserEvent) => callback(data);
      ipcRenderer.on('workspace-browser:event', listener);
      return () => { ipcRenderer.removeListener('workspace-browser:event', listener); };
    },
  } satisfies WorkspaceBrowserAPI,
  preview: {
    open: (filePath: string, baseDir?: string, mode?: 'file' | 'diff', sessionId?: string) =>
      ipcRenderer.invoke('preview:open', filePath, baseDir, mode, sessionId),
    isOpen: () => ipcRenderer.sendSync('preview:is-open'),
    onNavigate: (callback: (data: { filePath: string; baseDir?: string; mode?: 'file' | 'diff'; sessionId?: string }) => void) => {
      const listener = (_event: unknown, data: { filePath: string; baseDir?: string; mode?: 'file' | 'diff'; sessionId?: string }) => callback(data);
      ipcRenderer.on('preview:navigate', listener);
      return () => { ipcRenderer.removeListener('preview:navigate', listener); };
    },
  },
  install: {
    checkPrerequisites: () => ipcRenderer.invoke('install:check-prerequisites'),
    start: () => ipcRenderer.invoke('install:start'),
    cancel: () => ipcRenderer.invoke('install:cancel'),
    getLogs: () => ipcRenderer.invoke('install:get-logs'),
    onProgress: (callback: (data: unknown) => void) => {
      const listener = (_event: unknown, data: unknown) => callback(data);
      ipcRenderer.on('install:progress', listener);
      return () => { ipcRenderer.removeListener('install:progress', listener); };
    },
  },
  env: {
    reload: () => ipcRenderer.invoke('env:reload'),
    getWebSocketPort: () => ipcRenderer.invoke('get-web-socket-port'),
  },
  bridge: {
    isActive: () => ipcRenderer.invoke('bridge:is-active'),
  },
  agents: {
    fetch: (path: string) => ipcRenderer.invoke('agents:fetch', path),
    revealProviderKey: (providerId: number) => ipcRenderer.invoke('agents:reveal-provider-key', providerId),
  },
  auth: {
    logout: () => ipcRenderer.invoke('auth:logout'),
    login: (command: unknown) => ipcRenderer.invoke('auth:login', command),
    getState: () => ipcRenderer.invoke('auth:get-state'),
    getAccountSyncState: () => ipcRenderer.invoke('auth:get-account-sync-state'),
    retryAccountSync: () => ipcRenderer.invoke('auth:retry-account-sync'),
    getLoginPresentation: () => ipcRenderer.invoke('auth:get-login-presentation'),
    openSetup: () => ipcRenderer.invoke('auth:open-setup'),
    getUserInfo: () => ipcRenderer.invoke('auth:get-user-info'),
    getAccessToken: () => ipcRenderer.invoke('auth:get-access-token'),
    fetchAvatar: (url: string) => ipcRenderer.invoke('auth:fetch-avatar', url),
    onStateChanged: (callback: (state: unknown) => void) => {
      const listener = (_event: unknown, state: unknown) => callback(state);
      ipcRenderer.on('auth:state-changed', listener);
      return () => { ipcRenderer.removeListener('auth:state-changed', listener); };
    },
    onAccountSyncSettled: (callback: (state: unknown) => void) => {
      const listener = (_event: unknown, state: unknown) => callback(state);
      ipcRenderer.on('auth:account-sync-settled', listener);
      return () => { ipcRenderer.removeListener('auth:account-sync-settled', listener); };
    },
  },
  terminal: {
    create: (opts: { id: string; cwd: string; cols: number; rows: number }) =>
      ipcRenderer.invoke('terminal:create', opts),
    write: (id: string, data: string) =>
      ipcRenderer.send('terminal:write', { id, data }),
    resize: (id: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal:resize', { id, cols, rows }),
    kill: (id: string) =>
      ipcRenderer.invoke('terminal:kill', id),
    getCapabilities: () => ipcRenderer.invoke('terminal:capabilities'),
    onData: (callback: (data: { id: string; data: string }) => void) => {
      const listener = (_event: unknown, data: { id: string; data: string }) => callback(data);
      ipcRenderer.on('terminal:data', listener);
      return () => { ipcRenderer.removeListener('terminal:data', listener); };
    },
    onExit: (callback: (data: { id: string; code: number }) => void) => {
      const listener = (_event: unknown, data: { id: string; code: number }) => callback(data);
      ipcRenderer.on('terminal:exit', listener);
      return () => { ipcRenderer.removeListener('terminal:exit', listener); };
    },
  },
  theme: {
    get: () => ipcRenderer.sendSync('theme:get-sync'),
    set: (data: { mode?: string; themeFamily?: string }) => ipcRenderer.send('theme:set', data),
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onFocusState: (callback: (focused: boolean) => void) => {
      const listener = (_event: unknown, focused: boolean) => callback(focused);
      ipcRenderer.on('window:focus-state', listener);
      return () => { ipcRenderer.removeListener('window:focus-state', listener); };
    },
  },
  notification: {
    show: (data: { title: string; body: string; sessionId: string }) =>
      ipcRenderer.invoke('notification:show', data),
    onClick: (callback: (data: { sessionId: string }) => void) => {
      const listener = (_event: unknown, data: { sessionId: string }) => callback(data);
      ipcRenderer.on('notification:click', listener);
      return () => { ipcRenderer.removeListener('notification:click', listener); };
    },
  },
  shortcut: {
    get: () => ipcRenderer.invoke('shortcut:get'),
    set: (accelerator: string) => ipcRenderer.invoke('shortcut:set', accelerator),
    reset: () => ipcRenderer.invoke('shortcut:reset'),
    onFocusInput: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('shortcut:focus-input', listener);
      return () => { ipcRenderer.removeListener('shortcut:focus-input', listener); };
    },
  },
  updater: {
    isEnabled: () => ipcRenderer.invoke('updater:is-enabled'),
    checkForUpdates: () => ipcRenderer.invoke('updater:check'),
    downloadUpdate: () => ipcRenderer.invoke('updater:download'),
    quitAndInstall: () => ipcRenderer.invoke('updater:install'),
    getStatus: () => ipcRenderer.invoke('updater:get-status'),
    onStatus: (callback: (data: import('../src/types/electron').UpdateStatusEvent) => void) => {
      const listener = (_event: unknown, data: import('../src/types/electron').UpdateStatusEvent) => callback(data);
      ipcRenderer.on('updater:status', listener);
      return () => { ipcRenderer.removeListener('updater:status', listener); };
    },
  },
  autoStart: {
    get: () => ipcRenderer.invoke('autostart:get'),
    set: (enabled: boolean) => ipcRenderer.invoke('autostart:set', enabled),
  },
  stream: {
    powerBlockerStart: (sessionId: string) => ipcRenderer.invoke('stream:power-blocker-start', sessionId),
    powerBlockerStop: (sessionId: string) => ipcRenderer.invoke('stream:power-blocker-stop', sessionId),
  },
  power: {
    setApplicationActivityKeepalive: (enabled: boolean) => ipcRenderer.invoke('power:app-activity-keepalive-set', enabled),
    getPowerSource: () => ipcRenderer.invoke('power:get-power-source'),
    onPowerSourceChanged: (callback: (onBatteryPower: boolean) => void) => {
      const listener = (_event: unknown, onBatteryPower: boolean) => callback(onBatteryPower);
      ipcRenderer.on('power:source-changed', listener);
      return () => { ipcRenderer.removeListener('power:source-changed', listener); };
    },
  },
  hardwareAcceleration: {
    get: () => ipcRenderer.invoke('hardware-acceleration:get'),
    set: (enabled: boolean) => ipcRenderer.invoke('hardware-acceleration:set', enabled),
  },
  app: {
    restart: () => ipcRenderer.invoke('app:restart'),
  },
  shutdown: {
    getPending: () => ipcRenderer.invoke('shutdown:get-pending'),
    onPrompt: (callback: (payload: import('../src/types/electron').ShutdownPromptPayload) => void) => {
      const listener = (_event: unknown, payload: import('../src/types/electron').ShutdownPromptPayload) => callback(payload);
      ipcRenderer.on('shutdown:prompt', listener);
      return () => { ipcRenderer.removeListener('shutdown:prompt', listener); };
    },
    onProceedPrompt: (callback: (payload: import('../src/types/electron').ShutdownProceedPromptPayload) => void) => {
      const listener = (_event: unknown, payload: import('../src/types/electron').ShutdownProceedPromptPayload) => callback(payload);
      ipcRenderer.on('shutdown:proceed-prompt', listener);
      return () => { ipcRenderer.removeListener('shutdown:proceed-prompt', listener); };
    },
    onClear: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('shutdown:clear', listener);
      return () => { ipcRenderer.removeListener('shutdown:clear', listener); };
    },
    respond: (decision: import('../src/types/electron').ShutdownResponseDecision) =>
      ipcRenderer.invoke('shutdown:respond', decision),
    respondProceed: (payload: { promptId: string; shutdownId: string; choice: 'proceed' | 'cancel' }) =>
      ipcRenderer.invoke('shutdown:proceed-respond', payload),
  },
});
