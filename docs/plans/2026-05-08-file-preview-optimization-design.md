# File Preview Optimization Design

Date: 2026-05-08
Branch: `feat/optimize-file-preview`

## Goals

Four targeted optimizations to the file preview panel:

1. **File change auto-refresh** — preview updates automatically when AI modifies the file
2. **Rendered content auto-fit** — HTML/Markdown/image/PDF width adapts to panel width
3. **Persist file tree + preview state** — restore after page refresh via localStorage
4. **Word (.docx) preview** — render .docx files using mammoth.js

## 1. File Change Auto-Refresh

### Architecture

```
fs.watch (Node) → SSE endpoint → EventSource (browser) → PreviewPanel auto-refresh
```

### New files

- `src/app/api/files/watch/route.ts` — GET SSE endpoint. Accepts `path` param, uses `fs.watch` to monitor the single file. Sends `change` / `rename` events. Cleans up watcher on connection close.
- `src/hooks/useFileWatcher.ts` — Manages EventSource lifecycle. Accepts `filePath`, `onChange` callback. Auto-reconnects on error. 300ms debounce on callback.

### Changes

- `PreviewPanel.tsx` — Import and use `useFileWatcher` hook. When `onChange` fires, re-execute `loadPreview` logic (same fetch as current useEffect).

### Key decisions

- Watch only the **single currently-previewed file**, not a directory tree. Minimal resource usage.
- SSE over WebSocket: simpler, unidirectional, sufficient for push notifications.
- SSE over polling: event-driven, no wasted requests.
- 300ms debounce: avoids rapid re-fetches during multi-write operations.

## 2. Rendered Content Auto-Fit

CSS-only changes, no new components.

### Changes

- `PreviewViews.tsx` `RenderedView`: add `overflow-wrap: anywhere` and `max-w-full` to markdown container. Code blocks inside Streamdown already have horizontal scroll.
- `PreviewViews.tsx` `ImageView`: already has `max-w-full object-contain` — verify no issues.
- `PdfView`: `<object>` fills width — OK.
- New `DocxView`: rendered HTML in iframe, inherits auto-fit from iframe `w-full`.

## 3. Persist File Tree + Preview State

### Pattern

Follow existing `yione:chatlist-open` localStorage pattern in `AppShell.tsx`.

### Storage keys

- `yione:file-tree-open` — `boolean`, whether file tree panel is open
- `yione:preview-file` — `string | null`, currently previewed file path
- `yione:expanded-dirs` — `string[]` (JSON), expanded directory paths in file tree

### Changes

- `AppShell.tsx` — Initialize `fileTreeOpen` and `previewFile` from localStorage. Persist on state change. Skip restoration if pathname changed (different session).
- `FileTree.tsx` — Track expanded directories. Load from `yione:expanded-dirs` on mount. Persist on toggle.

### Key decisions

- Persist panel open/close + file path + expanded dirs only. Not persisting: panel width, scroll position, edit state.
- Reset preview on session change (existing behavior preserved).

## 4. Word (.docx) Preview

### Architecture

```
User clicks .docx → API detects docx → mammoth converts to HTML → FilePreview(type:'docx', content: html) → iframe renders
```

### Dependencies

- `mammoth` (npm) — converts .docx to HTML server-side

### Changes

- `src/lib/files.ts`:
  - New `isDocxFile(filePath)` — checks `.docx` extension
  - New `readDocxFile(filePath)` — uses `mammoth.convertToHtml()` to extract HTML
  - Remove `docx` from `NON_PREVIEWABLE_EXTENSIONS`
- `src/types/index.ts`: `FilePreview.type` add `'docx'` union member
- `src/app/api/files/preview/route.ts`: add docx detection branch before text fallback
- `src/components/layout/panels/PreviewViews.tsx`: new `DocxView` component — renders HTML in sandboxed iframe (same as HTML preview)
- `src/components/layout/panels/PreviewPanel.tsx`: add docx route in view rendering
- `src/i18n/en.ts`, `src/i18n/zh.ts`: add `preview.docxPreview` translation key

### Key decisions

- mammoth runs server-side (API route), not client-side. Keeps bundle size small.
- Reuse iframe rendering pattern from HTML preview.
- Only `.docx` supported (not `.doc` — that would require LibreOffice).

## File Change Summary

| File | Action | Description |
|------|--------|-------------|
| `src/lib/files.ts` | modify | +`isDocxFile`, +`readDocxFile`, remove docx from NON_PREVIEWABLE |
| `src/types/index.ts` | modify | FilePreview.type +`'docx'` |
| `src/app/api/files/preview/route.ts` | modify | +docx branch |
| `src/app/api/files/watch/route.ts` | **new** | SSE file watcher endpoint |
| `src/hooks/useFileWatcher.ts` | **new** | EventSource hook with debounce |
| `src/components/layout/panels/PreviewPanel.tsx` | modify | +useFileWatcher, +docx route |
| `src/components/layout/panels/PreviewViews.tsx` | modify | +DocxView, CSS auto-fit |
| `src/components/layout/AppShell.tsx` | modify | +localStorage persistence |
| `src/components/project/FileTree.tsx` | modify | +expanded dirs persistence |
| `src/i18n/en.ts` | modify | +docx key |
| `src/i18n/zh.ts` | modify | +docx key |
| `package.json` | modify | +`mammoth` |
