# Auto-Update Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Enable automatic update checking and in-app download + install using electron-updater with a generic provider pointing to an independent backend CDN.

**Architecture:** The existing `electron-updater` dependency and TypeScript types (`ElectronUpdaterAPI`, `UpdateStatusEvent`) are already in place. We fill in the stubs: implement `electron/updater.ts` with real auto-updater logic, bridge it through preload, consume it via a React hook, and render update UI in GeneralSection + a floating notification.

**Tech Stack:** Electron 40, electron-updater 6.x, React hooks, Next.js App Router, Tailwind CSS, existing UI primitives (`Button`, `Progress`, `AlertDialog`)

**Design doc:** `docs/plans/2026-04-02-auto-update-design.md`

---

### Task 1: Implement `electron/updater.ts`

**Files:**
- Modify: `electron/updater.ts` (full rewrite)

**Step 1: Write the implementation**

Replace the entire file with:

```typescript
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
```

**Step 2: Verify typecheck passes**

Run: `npm run typecheck`
Expected: PASS (no new errors)

**Step 3: Commit**

```bash
git add electron/updater.ts
git commit -m "feat(updater): implement auto-update logic with generic provider"
```

---

### Task 2: Update `electron/preload.ts` — Expose updater API

**Files:**
- Modify: `electron/preload.ts`

**Step 1: Add updater section to contextBridge**

After the `shortcut` block (line 79), before the closing `});` (line 80), add:

```typescript
  updater: {
    checkForUpdates: () => ipcRenderer.invoke('updater:check'),
    downloadUpdate: () => ipcRenderer.invoke('updater:download'),
    quitAndInstall: () => ipcRenderer.invoke('updater:install'),
    onStatus: (callback: (data: import('../src/types/electron').UpdateStatusEvent) => void) => {
      const listener = (_event: unknown, data: import('../src/types/electron').UpdateStatusEvent) => callback(data);
      ipcRenderer.on('updater:status', listener);
      return () => { ipcRenderer.removeListener('updater:status', listener); };
    },
  },
```

The full `contextBridge.exposeInMainWorld` call should now end with:

```typescript
  shortcut: {
    // ... existing shortcut code ...
  },
  updater: {
    checkForUpdates: () => ipcRenderer.invoke('updater:check'),
    downloadUpdate: () => ipcRenderer.invoke('updater:download'),
    quitAndInstall: () => ipcRenderer.invoke('updater:install'),
    onStatus: (callback: (data: import('../src/types/electron').UpdateStatusEvent) => void) => {
      const listener = (_event: unknown, data: import('../src/types/electron').UpdateStatusEvent) => callback(data);
      ipcRenderer.on('updater:status', listener);
      return () => { ipcRenderer.removeListener('updater:status', listener); };
    },
  },
});
```

**Step 2: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add electron/preload.ts
git commit -m "feat(preload): expose updater IPC bridge to renderer"
```

---

### Task 3: Update `electron/main.ts` — Register updater IPC and init

**Files:**
- Modify: `electron/main.ts`

**Step 1: Add updater import**

At line 8 (after `import { trySilentAuth, startLogin, handleLogout } from './auth-startup';`), add:

```typescript
import { initAutoUpdater, setUpdaterWindow, handleCheckForUpdates, handleDownloadUpdate, handleQuitAndInstall } from './updater';
```

**Step 2: Add IPC handlers**

After the shortcut IPC handlers block (around line 1260, before `// Native folder picker dialog`), add:

```typescript
  // --- Updater IPC handlers ---
  ipcMain.handle('updater:check', () => handleCheckForUpdates());
  ipcMain.handle('updater:download', () => handleDownloadUpdate());
  ipcMain.handle('updater:install', () => handleQuitAndInstall());
```

**Step 3: Initialize auto-updater after window creation**

In production mode (inside the `else` branch around line 1341), after the bridge auto-start block and before the closing `}`, add the init call. Specifically, after line 1362 (`autoStartReq.end();`) and before the closing `}` of the try block:

```typescript
      // Initialize auto-updater after server is ready
      if (mainWindow) {
        initAutoUpdater(mainWindow);
      }
```

Also update the `createWindow` function — after `mainWindow = new BrowserWindow(...)` and the existing event handlers, add:

```typescript
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
```

This already exists. No change needed there. But we need to update `setUpdaterWindow` when a new window is created. Inside `createWindow`, after `mainWindow = new BrowserWindow(windowOptions);` (line 644), add:

```typescript
  setUpdaterWindow(mainWindow);
```

**Step 4: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 5: Commit**

```bash
git add electron/main.ts
git commit -m "feat(main): register updater IPC handlers and init on startup"
```

---

### Task 4: Create `src/hooks/useUpdater.ts` — React hook

**Files:**
- Create: `src/hooks/useUpdater.ts`

**Step 1: Write the hook**

```typescript
'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type { UpdateStatusEvent } from '../types/electron';

type UpdaterStatus = UpdateStatusEvent['status'];

interface UseUpdaterReturn {
  status: UpdaterStatus | 'idle';
  info: UpdateStatusEvent['info'];
  progress: UpdateStatusEvent['progress'];
  error: string | undefined;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  quitAndInstall: () => Promise<void>;
}

export function useUpdater(): UseUpdaterReturn {
  const [status, setStatus] = useState<UpdaterStatus | 'idle'>('idle');
  const [info, setInfo] = useState<UpdateStatusEvent['info']>(undefined);
  const [progress, setProgress] = useState<UpdateStatusEvent['progress']>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const notifiedVersions = useRef<Set<string>>(new Set());
  const autoChecked = useRef(false);

  useEffect(() => {
    const api = window.electronAPI?.updater;
    if (!api) return;

    const unsubscribe = api.onStatus((event: UpdateStatusEvent) => {
      setStatus(event.status);
      setInfo(event.info);
      setProgress(event.progress);
      setError(event.error);
    });

    if (!autoChecked.current) {
      autoChecked.current = true;
      api.checkForUpdates().catch(() => {});
    }

    return unsubscribe;
  }, []);

  const checkForUpdates = useCallback(async () => {
    const api = window.electronAPI?.updater;
    if (!api) return;
    try {
      await api.checkForUpdates();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const downloadUpdate = useCallback(async () => {
    const api = window.electronAPI?.updater;
    if (!api) return;
    try {
      await api.downloadUpdate();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const quitAndInstall = useCallback(async () => {
    const api = window.electronAPI?.updater;
    if (!api) return;
    await api.quitAndInstall();
  }, []);

  return { status, info, progress, error, checkForUpdates, downloadUpdate, quitAndInstall };
}
```

**Step 2: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/hooks/useUpdater.ts
git commit -m "feat(hooks): add useUpdater hook for update state management"
```

---

### Task 5: Update `GeneralSection.tsx` — Add update UI

**Files:**
- Modify: `src/components/settings/GeneralSection.tsx`

**Step 1: Add imports**

At the top, add to existing imports:

```typescript
import { useUpdater } from '@/hooks/useUpdater';
import { Progress } from '@/components/ui/progress';
```

**Step 2: Add updater hook and UI**

Inside the `GeneralSection` component, after the existing hooks (line 38, after `const { t, locale, setLocale } = useTranslation();`), add:

```typescript
  const updater = useUpdater();
  const isUpdaterAvailable = typeof window !== 'undefined' && !!window.electronAPI?.updater;
```

**Step 3: Add update UI section in JSX**

After the `{isElectron && ( ... )}` block for global shortcut (ends at line 316 `</>)`), before the closing `</SettingsCard>` (line 318), add:

```tsx
        {isUpdaterAvailable && (
          <FieldRow
            label={t('settings.version' as Parameters<typeof t>[0]).replace('{version}', typeof window !== 'undefined' && window.electronAPI?.versions ? '...' : '0.1.2')}
            description={
              updater.status === 'checking' ? t('settings.checking' as Parameters<typeof t>[0]) :
              updater.status === 'available' ? t('settings.updateAvailable' as Parameters<typeof t>[0]).replace('{version}', updater.info?.version || '') :
              updater.status === 'not-available' ? t('settings.latestVersion' as Parameters<typeof t>[0]) :
              updater.status === 'downloading' ? `${t('update.downloading')} ${updater.progress ? `${Math.round(updater.progress.percent)}%` : ''}` :
              updater.status === 'downloaded' ? t('update.readyToInstall' as Parameters<typeof t>[0]).replace('{version}', updater.info?.version || '') :
              updater.status === 'error' ? updater.error || '' :
              ''
            }
            separator
          >
            <div className="flex items-center gap-2">
              {updater.status === 'idle' && (
                <Button variant="outline" size="sm" onClick={updater.checkForUpdates}>
                  {t('settings.checkForUpdates' as Parameters<typeof t>[0])}
                </Button>
              )}
              {updater.status === 'checking' && (
                <span className="text-xs text-muted-foreground animate-pulse">{t('settings.checking' as Parameters<typeof t>[0])}</span>
              )}
              {updater.status === 'available' && (
                <Button variant="outline" size="sm" onClick={updater.downloadUpdate}>
                  {t('update.installUpdate' as Parameters<typeof t>[0])}
                </Button>
              )}
              {updater.status === 'downloading' && (
                <Progress value={updater.progress?.percent ?? 0} className="w-32" />
              )}
              {updater.status === 'downloaded' && (
                <Button size="sm" onClick={updater.quitAndInstall}>
                  {t('update.restartNow' as Parameters<typeof t>[0])}
                </Button>
              )}
              {updater.status === 'error' && (
                <Button variant="outline" size="sm" onClick={updater.checkForUpdates}>
                  {t('settings.checkForUpdates' as Parameters<typeof t>[0])}
                </Button>
              )}
            </div>
          </FieldRow>
        )}
```

Note: The `t()` calls use `as Parameters<typeof t>[0]` to satisfy TypeScript since some keys may not be in the `TranslationKey` type yet. If they already are (check `src/i18n/en.ts`), just use `t('key')` directly.

**Step 4: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS (may need minor type adjustments)

**Step 5: Commit**

```bash
git add src/components/settings/GeneralSection.tsx
git commit -m "feat(settings): add update check UI to GeneralSection"
```

---

### Task 6: Create `UpdateNotification.tsx` — Floating notification

**Files:**
- Create: `src/components/ui/UpdateNotification.tsx`

**Step 1: Write the component**

```tsx
'use client';

import { useEffect, useState } from 'react';
import { useUpdater } from '@/hooks/useUpdater';
import { useTranslation } from '@/hooks/useTranslation';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

export function UpdateNotification() {
  const { status, info, progress, downloadUpdate, quitAndInstall } = useUpdater();
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (status === 'available' || status === 'downloaded') {
      setDismissed(false);
    }
  }, [status]);

  if (!window.electronAPI?.updater) return null;
  if (dismissed) return null;
  if (status !== 'available' && status !== 'downloading' && status !== 'downloaded') return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 max-w-sm rounded-lg border border-border bg-card p-4 shadow-lg">
      {status === 'available' && (
        <>
          <p className="text-sm font-medium mb-1">{t('update.newVersionAvailable')}</p>
          <p className="text-xs text-muted-foreground mb-3">
            Yi-One v{info?.version} is now available
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={downloadUpdate}>
              {t('update.installUpdate')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDismissed(true)}>
              {t('update.later')}
            </Button>
          </div>
        </>
      )}
      {status === 'downloading' && (
        <>
          <p className="text-sm font-medium mb-2">{t('update.downloading')}</p>
          <Progress value={progress?.percent ?? 0} className="mb-1" />
          <p className="text-xs text-muted-foreground text-right">
            {progress ? `${Math.round(progress.percent)}%` : ''}
          </p>
        </>
      )}
      {status === 'downloaded' && (
        <>
          <p className="text-sm font-medium mb-3">
            {t('update.readyToInstall').replace('{version}', info?.version || '')}
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={quitAndInstall}>
              {t('update.restartNow')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDismissed(true)}>
              {t('update.later')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
```

**Step 2: Mount in AppShell**

Find `src/components/layout/AppShell.tsx` and add `<UpdateNotification />` near the end of its JSX, before the closing tag. Import it at the top:

```typescript
import { UpdateNotification } from '@/components/ui/UpdateNotification';
```

Add in JSX (before closing `</div>` or equivalent):

```tsx
<UpdateNotification />
```

**Step 3: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/components/ui/UpdateNotification.tsx src/components/layout/AppShell.tsx
git commit -m "feat(ui): add UpdateNotification floating component and mount in AppShell"
```

---

### Task 7: Update `electron-builder.yml` — Generic provider

**Files:**
- Modify: `electron-builder.yml`

**Step 1: Change publish config**

Replace lines 4-7:

```yaml
publish:
  provider: github
  owner: yione
  repo: Yi-One
```

With:

```yaml
publish:
  provider: generic
  url: https://update.yione.app/updates
```

Note: The actual URL will depend on your CDN setup. Use an env var or update this when the backend is ready.

**Step 2: Commit**

```bash
git add electron-builder.yml
git commit -m "chore(builder): switch publish provider to generic for custom CDN"
```

---

### Task 8: Final verification

**Step 1: Run full test suite**

```bash
npm run test
```

Expected: All tests pass.

**Step 2: Run lint**

```bash
npm run lint
```

Expected: No new errors.

**Step 3: Manual smoke test**

1. Start dev server: `npm run dev`
2. Open `http://localhost:3000` — verify no console errors
3. Open Settings page — verify update UI renders in GeneralSection (will show "Check for Updates" button, but clicking it won't work in browser mode since `window.electronAPI?.updater` is undefined)
4. Start Electron dev: `npm run electron:dev`
5. Open Settings — verify update section shows "Check for Updates"
6. Check DevTools console for `[updater]` messages

**Step 4: Commit any fixups**

```bash
git add -A
git commit -m "fix(updater): address lint/typecheck issues from integration testing"
```

---

## Summary of Changes

| File | Action | Description |
|------|--------|-------------|
| `electron/updater.ts` | Rewrite | Implement auto-updater with generic provider, IPC status push |
| `electron/preload.ts` | Modify | Add `updater` to contextBridge (check/download/install/onStatus) |
| `electron/main.ts` | Modify | Import updater, register IPC handlers, init on startup |
| `src/hooks/useUpdater.ts` | Create | React hook wrapping ElectronUpdaterAPI |
| `src/components/settings/GeneralSection.tsx` | Modify | Add update check section (version + status + actions) |
| `src/components/ui/UpdateNotification.tsx` | Create | Floating notification toast for available/downloaded updates |
| `src/components/layout/AppShell.tsx` | Modify | Mount UpdateNotification |
| `electron-builder.yml` | Modify | Switch publish from github to generic provider |

## Out of Scope (separate tasks)

- CI workflow changes (upload `.blockmap` + `latest*.yml` to CDN)
- Independent backend service development
- macOS notarization setup
- CDN upload tooling/config
