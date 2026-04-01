# Global Keyboard Shortcut Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a system-level global keyboard shortcut that toggles the Yi-One window visibility (show/hide), configurable in Settings > General.

**Architecture:** Use Electron's built-in `globalShortcut` module to register a platform-default accelerator (macOS: `Control+`` , Windows: `Alt+`` ). Persist to `theme-cache.json` alongside `closeBehavior`. Three new IPC handlers (`shortcut:get`, `shortcut:set`, `shortcut:reset`) follow the exact same pattern as close-behavior.

**Tech Stack:** Electron `globalShortcut` API, existing IPC/preload/type pattern, `FieldRow` + `Button` UI components, Tailwind CSS.

---

### Task 1: Add `globalShortcut` registration logic in main process

**Files:**
- Modify: `electron/main.ts:1` (import)
- Modify: `electron/main.ts:43-44` (module-level state)
- Modify: `electron/main.ts:1133-1157` (new IPC handlers, after close-behavior)
- Modify: `electron/main.ts:1318-1347` (before-quit cleanup)

**Step 1: Add `globalShortcut` to import and module-level state**

In `electron/main.ts` line 1, add `globalShortcut` to the Electron import:

```typescript
import { app, BrowserWindow, nativeImage, dialog, session, utilityProcess, ipcMain, shell, Tray, Menu, nativeTheme, globalShortcut } from 'electron';
```

Add module-level state after line 44 (`let forceQuit = false;`):

```typescript
const DEFAULT_SHORTCUT = process.platform === 'darwin' ? 'Control+`' : 'Alt+`';
let currentShortcut: string | null = null;
```

**Step 2: Add helper functions**

Add these after `getCloseBehavior()` (after line 189):

```typescript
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

function registerGlobalShortcut(accelerator: string): boolean {
  globalShortcut.unregisterAll();
  const success = globalShortcut.register(accelerator, () => {
    if (mainWindow) {
      if (mainWindow.isVisible()) {
        mainWindow.hide();
      } else {
        showOrRestoreWindow();
      }
    } else {
      showOrRestoreWindow();
    }
  });
  if (success) {
    currentShortcut = accelerator;
  } else {
    if (currentShortcut) {
      globalShortcut.register(currentShortcut, () => {
        if (mainWindow) {
          if (mainWindow.isVisible()) {
            mainWindow.hide();
          } else {
            showOrRestoreWindow();
          }
        } else {
          showOrRestoreWindow();
        }
      });
    }
  }
  return success;
}
```

**Step 3: Add IPC handlers**

After the close-behavior IPC handlers (after line 1157), add:

```typescript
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
```

**Step 4: Register on startup and unregister on quit**

In `app.whenReady()`, after the closeBehavior is read (around line 1190 where terminal handlers are set up, but before the dev/prod window creation), add registration. Place it right before `// --- End terminal IPC handlers ---`:

Actually, the best place is right after the IPC handlers are registered and before the auth check. Insert before line 1202 (`// --- Authentication check ---`):

```typescript
  // --- Register global shortcut ---
  const storedShortcut = getStoredShortcut();
  registerGlobalShortcut(storedShortcut);
  // --- End global shortcut registration ---
```

In `app.on('before-quit')` (line 1318), add cleanup after `forceQuit = true;`:

```typescript
  globalShortcut.unregisterAll();
```

**Step 5: Verify**

Run: `npm run typecheck`
Expected: No type errors in `electron/main.ts`

**Step 6: Commit**

```bash
git add electron/main.ts
git commit -m "feat: add globalShortcut registration and IPC handlers in main process"
```

---

### Task 2: Expose shortcut API in preload and add TypeScript types

**Files:**
- Modify: `electron/preload.ts` (add shortcut namespace)
- Modify: `src/types/electron.d.ts` (add ElectronShortcutAPI)

**Step 1: Add shortcut namespace to preload**

In `electron/preload.ts`, after the `window` namespace (after line 69), add:

```typescript
  shortcut: {
    get: () => ipcRenderer.invoke('shortcut:get'),
    set: (accelerator: string) => ipcRenderer.invoke('shortcut:set', accelerator),
    reset: () => ipcRenderer.invoke('shortcut:reset'),
  },
```

**Step 2: Add TypeScript interface**

In `src/types/electron.d.ts`, after the `ElectronWindowAPI` interface (after line 72), add:

```typescript
interface ElectronShortcutAPI {
  get: () => Promise<{ accelerator: string; isRegistered: boolean }>;
  set: (accelerator: string) => Promise<{ success: boolean; error?: string }>;
  reset: () => Promise<{ success: boolean; accelerator: string }>;
}
```

In the `ElectronAPI` interface (line 74), add after `window?: ElectronWindowAPI;`:

```typescript
  shortcut?: ElectronShortcutAPI;
```

**Step 3: Verify**

Run: `npm run typecheck`
Expected: No type errors

**Step 4: Commit**

```bash
git add electron/preload.ts src/types/electron.d.ts
git commit -m "feat: expose shortcut API in preload and add TypeScript types"
```

---

### Task 3: Add i18n translation keys

**Files:**
- Modify: `src/i18n/en.ts` (add shortcut keys after close behavior section)
- Modify: `src/i18n/zh.ts` (add shortcut keys after close behavior section)

**Step 1: Add English translations**

In `src/i18n/en.ts`, after `'settings.closeMinimizeToTray': 'Minimize to Tray',` (line 95), add:

```typescript
  'settings.globalShortcut': 'Global Shortcut',
  'settings.globalShortcutDesc': 'Show or hide the application window with a keyboard shortcut',
  'settings.globalShortcutRecord': 'Record Shortcut',
  'settings.globalShortcutRecording': 'Press new shortcut…',
  'settings.globalShortcutReset': 'Reset',
  'settings.globalShortcutConflict': 'Shortcut is already in use by another application. Please choose a different combination.',
  'settings.globalShortcutPlatformHint': 'Default: {shortcut}',
```

**Step 2: Add Chinese translations**

In `src/i18n/zh.ts`, in the same position (after close behavior keys), add the equivalent Chinese translations:

```typescript
  'settings.globalShortcut': '全局快捷键',
  'settings.globalShortcutDesc': '使用键盘快捷键显示或隐藏应用窗口',
  'settings.globalShortcutRecord': '录制快捷键',
  'settings.globalShortcutRecording': '请按下新的快捷键…',
  'settings.globalShortcutReset': '重置',
  'settings.globalShortcutConflict': '快捷键已被其他应用占用，请选择其他组合。',
  'settings.globalShortcutPlatformHint': '默认：{shortcut}',
```

**Step 3: Verify**

Run: `npm run typecheck`
Expected: No type errors, new keys accepted

**Step 4: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat: add i18n keys for global shortcut settings"
```

---

### Task 4: Add shortcut settings UI in GeneralSection

**Files:**
- Modify: `src/components/settings/GeneralSection.tsx`

**Step 1: Add state and effect for shortcut**

In `GeneralSection.tsx`, add imports at the top. After the existing imports (line 23), add:

```typescript
import { Button } from "@/components/ui/button";
```

Add state variables after `const [isElectron, setIsElectron] = useState(false);` (line 32):

```typescript
  const [shortcutInfo, setShortcutInfo] = useState<{ accelerator: string; isRegistered: boolean } | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
```

Add shortcut loading in the existing `useEffect` (line 36-43), inside the `if` block after getting close behavior:

```typescript
      window.electronAPI.shortcut?.get().then((info) => {
        setShortcutInfo(info);
      });
```

**Step 2: Add shortcut handlers**

After `handleCloseBehaviorChange` (line 113-117), add:

```typescript
  const formatAccelerator = (accel: string): string => {
    const isMac = typeof window !== 'undefined' && window.electronAPI?.versions?.platform === 'darwin';
    return accel
      .replace('Control', isMac ? '⌃' : 'Ctrl')
      .replace('CommandOrControl', isMac ? '⌘' : 'Ctrl')
      .replace('Alt', isMac ? '⌥' : 'Alt')
      .replace('Shift', isMac ? '⇧' : 'Shift')
      .replace('+', ' + ');
  };

  const startRecording = () => {
    setIsRecording(true);
    setShortcutError(null);
  };

  const cancelRecording = () => {
    setIsRecording(false);
    setShortcutError(null);
  };

  useEffect(() => {
    if (!isRecording) return;

    const handleKeyDown = async (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cancelRecording();
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const parts: string[] = [];
      if (e.ctrlKey) parts.push('Control');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      if (e.metaKey) parts.push('Super');

      const key = e.key;
      if (!['Control', 'Alt', 'Shift', 'Meta'].includes(key)) {
        parts.push(key.length === 1 ? key.toUpperCase() : key);
      }

      if (parts.length < 2) return;

      const accelerator = parts.join('+');
      const result = await window.electronAPI?.shortcut?.set(accelerator);
      if (result?.success) {
        setShortcutInfo({ accelerator, isRegistered: true });
        setIsRecording(false);
        setShortcutError(null);
      } else {
        setShortcutError('conflict');
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isRecording]);

  const handleResetShortcut = async () => {
    const result = await window.electronAPI?.shortcut?.reset();
    if (result?.success) {
      setShortcutInfo({ accelerator: result.accelerator, isRegistered: true });
      setShortcutError(null);
    }
  };
```

**Step 3: Add shortcut UI in the JSX**

After the close behavior `FieldRow` (after line 188, before `{isElectron && (` closes at line 189), add inside the `{isElectron && (` block:

```tsx
          <FieldRow
            label={t('settings.globalShortcut')}
            description={t('settings.globalShortcutDesc')}
            separator
          >
            <div className="flex items-center gap-2">
              {isRecording ? (
                <span className="text-xs text-muted-foreground animate-pulse">
                  {t('settings.globalShortcutRecording')}
                </span>
              ) : (
                <kbd className="inline-flex items-center rounded border border-border bg-muted px-2 py-0.5 text-xs font-mono">
                  {shortcutInfo ? formatAccelerator(shortcutInfo.accelerator) : '...'}
                </kbd>
              )}
              {isRecording ? (
                <Button variant="ghost" size="sm" onClick={cancelRecording}>
                  {t('settings.cancel')}
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={startRecording}>
                  {t('settings.globalShortcutRecord')}
                </Button>
              )}
              {!isRecording && (
                <Button variant="ghost" size="sm" onClick={handleResetShortcut}>
                  {t('settings.globalShortcutReset')}
                </Button>
              )}
            </div>
          </FieldRow>
          {shortcutError === 'conflict' && (
            <StatusBanner variant="error">
              {t('settings.globalShortcutConflict')}
            </StatusBanner>
          )}
```

**Step 4: Verify**

Run: `npm run typecheck`
Expected: No type errors

Run: `npm run lint`
Expected: No lint errors

**Step 5: Commit**

```bash
git add src/components/settings/GeneralSection.tsx
git commit -m "feat: add global shortcut settings UI with recording and conflict detection"
```

---

### Task 5: Integration test — manual verification

**Prerequisites:** Dev server running (`npm run dev`) and Electron dev mode (`npm run electron:dev`).

**Step 1: Verify default shortcut works**

1. Launch app in Electron mode
2. Press `Control+`` (macOS) or `Alt+`` (Windows)
3. Expected: Window hides. Press again — window reappears and focuses.

**Step 2: Verify settings UI**

1. Go to Settings > General
2. Expected: "Global Shortcut" row appears showing the current shortcut
3. Click "Record Shortcut" → press a new combination (e.g. `Ctrl+Shift+K`)
4. Expected: New shortcut displayed, old one no longer works, new one toggles window

**Step 3: Verify conflict detection**

1. Open another app that uses a common shortcut
2. Try to record that same shortcut in Yi-One
3. Expected: Red error banner "Shortcut is already in use"

**Step 4: Verify reset**

1. Click "Reset" button
2. Expected: Shortcut returns to platform default

**Step 5: Verify persistence**

1. Set a custom shortcut
2. Quit and restart the app
3. Expected: Custom shortcut still works, settings UI shows it

**Step 6: Final commit if any fixes needed**

```bash
git add -A
git commit -m "fix: address global shortcut integration issues"
```
