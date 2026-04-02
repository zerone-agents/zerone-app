# Auto-Update Design

Date: 2026-04-02
Status: Approved

## Overview

Enable automatic update checking and in-app download + install for Yi-One desktop app (Electron), using `electron-updater` with a custom `generic` provider pointing to an independent backend service on our own CDN. This avoids dependency on GitHub connectivity, which is unstable in mainland China.

## Requirements

- Independent backend service for version metadata + installer hosting (own CDN)
- In-app download + install (not browser redirect)
- Auto-check on startup
- macOS + Windows simultaneous support
- macOS: accept Gatekeeper friction from unsigned builds (no notarization)

## Decision: electron-updater + Generic Provider

### Alternatives Considered

1. **electron-updater + Generic Provider** (chosen) — `electron-updater` already installed, types/i18n pre-defined, minimal implementation
2. **Fully custom updater** — full control but massive implementation effort (DMG mount, .app replace, NSIS silent install, progress, resume)
3. **GitHub proxy mirror** — adds server complexity for syncing, still depends on GitHub release flow

## Architecture

```
┌─────────────────────────────────────────────────┐
│  Independent Backend (own CDN)                    │
│                                                   │
│  GET /updates/latest-mac.yml                      │
│  GET /updates/latest.yml                          │
│  GET /updates/Yi-One-{ver}.dmg                    │
│  GET /updates/Yi-One-Setup-{ver}.exe              │
└────────────────────┬────────────────────────────┘
                     │ HTTPS
                     ▼
┌─────────────────────────────────────────────────┐
│  Electron Main Process (electron/updater.ts)      │
│                                                   │
│  electron-updater.autoUpdater                     │
│  ├── provider: GenericProvider → backend URL      │
│  ├── auto-check on startup                        │
│  ├── download to userData/updates/                │
│  └── IPC events → renderer                        │
│                                                   │
│  IPC channels:                                    │
│  updater:status   → status push (with progress)   │
│  updater:check    → manual check                  │
│  updater:download → start download                │
│  updater:install  → quitAndInstall()              │
└────────────────────┬────────────────────────────┘
                     │ contextBridge
                     ▼
┌─────────────────────────────────────────────────┐
│  Renderer (Next.js)                               │
│                                                   │
│  preload.ts → window.electronAPI.updater          │
│  hooks/useUpdater.ts → state management           │
│  GeneralSection.tsx → version + check button      │
│  UpdateNotification.tsx → toast/modal             │
└─────────────────────────────────────────────────┘
```

## Backend API

### Version Metadata

electron-updater's `GenericProvider` expects standard YAML files:

**macOS** — `GET https://{server}/updates/latest-mac.yml`
```yaml
version: 0.2.0
files:
  - url: Yi-One-0.2.0-arm64.dmg
    sha512: <base64-encoded-sha512>
    size: 123456789
path: Yi-One-0.2.0-arm64.dmg
sha512: <base64-encoded-sha512>
releaseDate: '2026-04-02T10:00:00.000Z'
```

**Windows** — `GET https://{server}/updates/latest.yml`
```yaml
version: 0.2.0
files:
  - url: Yi-One-Setup-0.2.0.exe
    sha512: <base64-encoded-sha512>
    size: 98765432
path: Yi-One-Setup-0.2.0.exe
sha512: <base64-encoded-sha512>
releaseDate: '2026-04-02T10:00:00.000Z'
```

### File Hosting

```
https://{cdn}/updates/
├── latest-mac.yml
├── latest.yml
├── Yi-One-0.2.0-arm64.dmg
├── Yi-One-0.2.0-arm64.dmg.blockmap
├── Yi-One-0.2.0-x64.dmg
├── Yi-One-0.2.0-x64.dmg.blockmap
├── Yi-One-Setup-0.2.0.exe
├── Yi-One-Setup-0.2.0.exe.blockmap
```

### Admin API (optional, for publishing)

```
POST /api/admin/releases/upload
  → upload installer + auto-generate latest*.yml + blockmap
  → requires API key auth
```

## Main Process Implementation

### electron/updater.ts

```typescript
autoUpdater.autoDownload = false;
autoUpdater.autoRunAppAfterInstall = true;
autoUpdater.setFeedURL({
  provider: 'generic',
  url: `${UPDATE_SERVER_URL}/updates`,
});
```

State machine: `idle → checking → available/not-available → downloading → downloaded → error`

### electron/preload.ts

Add `updater` to `contextBridge.exposeInMainWorld` mapping to IPC channels. Types already defined in `src/types/electron.d.ts` (`ElectronUpdaterAPI`, `UpdateStatusEvent`).

### electron/main.ts

Call `initAutoUpdater(win)` after `app.whenReady()`, which triggers `autoUpdater.checkForUpdates()`.

## Renderer UI

### Hook: src/hooks/useUpdater.ts

- Exposes: `status`, `info`, `progress`, `error`
- Methods: `checkForUpdates()`, `downloadUpdate()`, `quitAndInstall()`
- Auto-calls `checkForUpdates()` on mount (Electron only)

### Settings Page: GeneralSection.tsx

```
┌─────────────────────────────────────────┐
│  Version 0.1.2          [Check Updates] │
├─────────────────────────────────────────┤
│  - idle:        (hidden)                │
│  - checking:    spinner + "Checking..." │
│  - available:   ⚠️ Update: v0.2.0       │
│  - latest:      ✓ Latest version        │
│  - downloading: progress bar + %        │
│  - downloaded:  [Restart to Update]     │
│  - error:       red error message       │
└─────────────────────────────────────────┘
```

### Update Notification: UpdateNotification.tsx (new)

Toast/modal when new version detected on startup:

```
┌──────────────────────────────────────────┐
│  New Version Available                   │
│  Yi-One v0.2.0 is now available          │
│  [Download & Install]    [Later]         │
│  → after download:                       │
│  [Restart Now]           [Later]         │
└──────────────────────────────────────────┘
```

Uses pre-defined i18n keys: `update.newVersionAvailable`, `update.downloading`, `update.restartToUpdate`, `update.restartNow`, `update.installUpdate`, `update.later`, `update.readyToInstall`.

All update UI is Electron-only (`if (!window.electronAPI?.updater) return null`).

## Error Handling

| Scenario | Handling |
|----------|----------|
| Backend unreachable | Silent fail, log `[updater] check failed: ...` |
| Download interrupted | electron-updater built-in resume |
| SHA512 mismatch | electron-updater auto-detects, `error` event, prompt retry |
| macOS Gatekeeper block | Post-install toast: go to System Settings → Privacy to allow |
| User closes app during download | Cache persists in `userData/updates/`, resume on next launch |
| Concurrent checks | Mutex/flag to prevent parallel check requests |
| Version downgrade | Not supported, only checks for higher versions |

## Configuration

- **Check interval**: once on startup, no periodic polling
- **Auto-download**: disabled (`autoDownload: false`), user confirms first
- **Notification frequency**: same version notified only once per session

## CI Release Flow Changes

### Current
```
git tag v0.2.0 → CI build → electron-builder --publish never
→ upload installers to GitHub Release only
```

### New
```
git tag v0.2.0 → CI build → electron-builder --publish never (unchanged)
→ generates: installers + .blockmap + latest*.yml
→ CI Release job:
    1. Upload installers to GitHub Release (unchanged)
    2. Upload installers + .blockmap + latest*.yml to own CDN
```

### Config Changes

**electron-builder.yml** — change `publish`:
```yaml
publish:
  provider: generic
  url: https://{cdn}/updates
```

### Per-Release Artifacts

| File | GitHub | CDN |
|------|--------|-----|
| `Yi-One-{ver}-arm64.dmg` | ✓ | ✓ |
| `Yi-One-{ver}-arm64.dmg.blockmap` | - | ✓ |
| `Yi-One-{ver}-x64.dmg` | ✓ | ✓ |
| `Yi-One-{ver}-x64.dmg.blockmap` | - | ✓ |
| `latest-mac.yml` | - | ✓ |
| `Yi-One-Setup-{ver}.exe` | ✓ | ✓ |
| `Yi-One-Setup-{ver}.exe.blockmap` | - | ✓ |
| `latest.yml` | - | ✓ |
| `SHA256SUMS.txt` | ✓ | - |

## Implementation Scope (client-side only)

### Files to Modify

1. `electron/updater.ts` — implement actual electron-updater logic
2. `electron/preload.ts` — expose `updater` in contextBridge
3. `electron/main.ts` — call `initAutoUpdater(win)`
4. `src/hooks/useUpdater.ts` — new React hook
5. `src/components/settings/GeneralSection.tsx` — add update UI section
6. `src/components/ui/UpdateNotification.tsx` — new notification component

### Files Already Ready

- `src/types/electron.d.ts` — types already defined
- `src/i18n/en.ts` + `zh.ts` — strings already defined
- `electron-updater` — already installed as dependency

### CI Changes (separate scope)

- Modify `electron-builder.yml` publish config
- Update `.github/workflows/build.yml` release job to upload to CDN
- CDN upload method TBD based on CDN provider
