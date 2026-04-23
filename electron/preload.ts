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
  },
  bridge: {
    isActive: () => ipcRenderer.invoke('bridge:is-active'),
  },
  auth: {
    logout: () => ipcRenderer.invoke('auth:logout'),
    login: () => ipcRenderer.invoke('auth:login'),
    getUserInfo: () => ipcRenderer.invoke('auth:get-user-info'),
    fetchAvatar: (url: string) => ipcRenderer.invoke('auth:fetch-avatar', url),
    onInitialized: (callback: (success: boolean) => void) => {
      const listener = (_event: unknown, success: boolean) => callback(success);
      ipcRenderer.on('auth:initialized', listener);
      return () => { ipcRenderer.removeListener('auth:initialized', listener); };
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
    getCloseBehavior: () => ipcRenderer.invoke('window:get-close-behavior'),
    setCloseBehavior: (behavior: string) => ipcRenderer.invoke('window:set-close-behavior', behavior),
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
  cron: {
    list: () => ipcRenderer.invoke('cron:list'),
    create: (params: import('../src/types/index').CreateCronTaskParams) =>
      ipcRenderer.invoke('cron:create', params),
    delete: (id: string) => ipcRenderer.invoke('cron:delete', id),
    onFire: (callback: (task: import('../src/types/index').CronTask) => void) => {
      const listener = (_event: unknown, task: import('../src/types/index').CronTask) => callback(task);
      ipcRenderer.on('cron:fire', listener);
      return () => { ipcRenderer.removeListener('cron:fire', listener); };
    },
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('cron:changed', listener);
      return () => { ipcRenderer.removeListener('cron:changed', listener); };
    },
    getExecutions: (cronTaskId: string, limit?: number, offset?: number) =>
      ipcRenderer.invoke('cron:getExecutions', cronTaskId, limit, offset),
    getExecution: (executionId: string) =>
      ipcRenderer.invoke('cron:getExecution', executionId),
  },
  autoStart: {
    get: () => ipcRenderer.invoke('autostart:get'),
    set: (enabled: boolean) => ipcRenderer.invoke('autostart:set', enabled),
  },
});
