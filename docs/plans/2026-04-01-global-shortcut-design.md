# Global Keyboard Shortcut Design

**Date:** 2026-04-01
**Status:** Approved

## Overview

Add a system-level global keyboard shortcut that toggles the Yi-One window visibility (show/hide), even when the app is not in the foreground. Users can customize the shortcut in Settings.

## Requirements

1. **Toggle behavior:** Press once to show and focus the window, press again to hide it.
2. **Default shortcuts:** macOS `Control+`` , Windows/Linux `Alt+`` .
3. **User-configurable:** Users can record a new shortcut in Settings > General.
4. **Conflict detection:** If the shortcut is occupied by another app, show an error and allow re-recording.
5. **Electron-only:** This feature only appears when running inside Electron (same as "Close Behavior").

## Approach

Use Electron's built-in `globalShortcut` module. No third-party dependencies.

### Why not alternatives?

- Third-party libs (iohook, etc.) introduce native module compilation issues with Electron 40.
- Renderer-level keyboard events only work when the app is focused.

## Architecture

```
Renderer (Settings UI)
  │ ipcRenderer.invoke('shortcut:get')
  │ ipcRenderer.invoke('shortcut:set', accelerator)
  │ ipcRenderer.invoke('shortcut:reset')
  ▼
Main Process (electron/main.ts)
  │ globalShortcut.register(accelerator, callback)
  │ callback: mainWindow.isVisible() ? hide() : showOrRestoreWindow()
  │ persist to theme-cache.json
  ▼
theme-cache.json
  { ..., "globalShortcut": "Control+`" }
```

## IPC Interface

| Handler | Params | Returns | Description |
|---------|--------|---------|-------------|
| `shortcut:get` | none | `{ accelerator: string, isRegistered: boolean }` | Get current shortcut |
| `shortcut:set` | `{ accelerator: string }` | `{ success: boolean, error?: string }` | Set new shortcut |
| `shortcut:reset` | none | `{ success: boolean, accelerator: string }` | Reset to platform default |

## Data Flow

1. **Startup:** `app.whenReady()` → read `globalShortcut` from `theme-cache.json` (or use platform default) → `globalShortcut.register()`
2. **User changes shortcut:** Settings UI records new key combo → IPC `shortcut:set` → unregister old → register new → persist
3. **Shortcut triggered:** System captures key → callback toggles window visibility
4. **Conflict:** `register()` returns false → renderer shows conflict message
5. **Quit:** `app.on('before-quit')` → `globalShortcut.unregisterAll()`

## Settings UI

Located in `GeneralSection.tsx`, Electron-only section (alongside "Close Behavior"):

- Label: "Global Shortcut" / "全局快捷键"
- Display: Current shortcut in platform-friendly format (macOS: `⌃`` , Windows: `Alt+`` )
- **[Modify]** button: Enters recording mode, shows "Press new shortcut…", captures keydown combination
- **[Reset]** button: Restores platform default
- **Conflict state:** Red error message when `shortcut:set` returns `success: false`

### Recording Flow

```
Click [Modify] → isRecording = true
  → Show "Press new shortcut…"
  → Listen keydown, collect modifier + key
  → Format as Electron accelerator (e.g. "Control+`")
  → Call shortcut:set
    → Success: exit recording, show new shortcut
    → Failure: show conflict message, stay in recording mode
Esc → Cancel recording
```

## Error Handling

| Scenario | Handling |
|----------|----------|
| Shortcut occupied by another app | `register()` returns false → UI shows conflict, keeps old shortcut |
| macOS accessibility permission missing | Same as above; conflict message hints about permission |
| Invalid accelerator string | Validate on renderer side before sending IPC |
| Window doesn't exist | Callback checks `mainWindow`, falls back to `showOrRestoreWindow()` |
| App quitting | `before-quit` calls `unregisterAll()` |

## Files to Change

| File | Change |
|------|--------|
| `electron/main.ts` | Import `globalShortcut`; add register/unregister functions; 3 IPC handlers; cleanup on quit |
| `electron/preload.ts` | Add `shortcut` namespace with `get`/`set`/`reset` |
| `src/types/electron.d.ts` | Add `ElectronShortcutAPI` interface |
| `src/components/settings/GeneralSection.tsx` | Add shortcut settings UI with recording |
| `src/i18n/en.ts` | Add `settings.globalShortcut.*` keys |
| `src/i18n/zh.ts` | Add `settings.globalShortcut.*` keys |

## Default Shortcuts

| Platform | Default | Electron Accelerator |
|----------|---------|---------------------|
| macOS | `⌃`` (Control + Backtick) | `Control+`` |
| Windows/Linux | `Alt+`` | `Alt+`` |

## Reference

- Electron `globalShortcut` docs: https://www.electronjs.org/docs/api/global-shortcut
- Existing pattern: `closeBehavior` (commit `a9abf97`) — same Electron-level setting flow
