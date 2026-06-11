# Preview Pop-Out: Open File Preview in New Window

## Goal

Add "Open in New Window" to the preview panel's "..." menu. Creates a new Electron BrowserWindow showing only the file preview/edit UI. The original window's preview panel closes (not auto-restored).

## Architecture

New window loads the same Next.js app at `/preview?path=xxx&baseDir=xxx`, reusing all existing API routes and UI components.

```
User clicks "..." → "Open in New Window"
  → Renderer: window.electronAPI.preview.open(filePath, baseDir)
  → Main: createPreviewWindow(path, baseDir)
  → new BrowserWindow → loadURL(/preview?path=xxx&baseDir=xxx)
  → Original window: setPreviewFile(null) closes preview
```

## Files Changed

| File | Change |
|------|--------|
| `electron/main.ts` | Add `createPreviewWindow()` + IPC handler `preview:open` |
| `electron/preload.ts` | Add `preview.open(path, baseDir)` bridge |
| `src/app/preview/page.tsx` | **New**: standalone preview page route |
| `src/components/preview/PreviewStandalone.tsx` | **New**: standalone preview component |
| `src/components/layout/panels/PreviewPanel.tsx` | Add menu item "Open in New Window" |

## New Window UI

- Minimal layout: title bar (filename + action buttons) + content area fills remaining space
- Reuses PreviewViews, EditView, useFileEdit, useFileWatcher
- Cmd+S save support
- Window title = filename
- macOS: `titleBarStyle: 'hiddenInset'`

## Design Decisions

- **BrowserWindow over window.open**: native window experience, separate taskbar entry, controllable size/position
- **Same Next.js app route**: reuses API routes and components without duplication
- **No auto-restore on close**: simpler, user can reopen preview from file tree
- **URL params for file path**: stateless, no IPC needed for file metadata
