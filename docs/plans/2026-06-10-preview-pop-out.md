# Preview Pop-Out Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add "Open in New Window" to the preview panel's "..." menu, creating a standalone Electron BrowserWindow for file preview/edit.

**Architecture:** New BrowserWindow loads `/preview?path=xxx&baseDir=xxx` from the same Next.js app. The route renders a standalone preview component that reuses all existing preview/edit hooks and views. Original window closes its preview panel after opening.

**Tech Stack:** Electron BrowserWindow, Next.js App Router, existing hooks (useFileEdit, useFileWatcher), existing views (PreviewViews, EditView).

---

### Task 1: Add IPC bridge for opening preview window

**Files:**
- Modify: `electron/preload.ts` (add `preview.open`)
- Modify: `electron/main.ts` (add `preview:open` handler + `createPreviewWindow`)

**Step 1: Add `createPreviewWindow` function in `electron/main.ts`**

Insert after the `createWindow` function (after line 714). This function creates a child BrowserWindow with the same preload and theming:

```typescript
function createPreviewWindow(filePath: string, baseDir?: string) {
  const port = serverPort || (isDev ? 3000 : 3000);
  const params = new URLSearchParams({ path: filePath });
  if (baseDir) params.set('baseDir', baseDir);
  const url = `http://127.0.0.1:${port}/preview?${params.toString()}`;

  const fileName = filePath.split(/[\\/]/).pop() || filePath;

  const opts: Electron.BrowserWindowConstructorOptions = {
    width: 720,
    height: 600,
    minWidth: 400,
    minHeight: 300,
    backgroundColor: getThemeMode() === 'dark' ? '#1a1a1a' : '#ffffff',
    icon: getIconPath(),
    title: fileName,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  };

  if (process.platform === 'darwin') {
    opts.titleBarStyle = 'hiddenInset';
    opts.trafficLightPosition = { x: 16, y: 15 };
  } else if (process.platform === 'win32') {
    opts.titleBarStyle = 'hidden';
  }

  const win = new BrowserWindow(opts);
  win.loadURL(url);

  win.webContents.setWindowOpenHandler(({ url: u }) => {
    shell.openExternal(u);
    return { action: 'deny' };
  });

  if (isDev) {
    win.webContents.openDevTools({ mode: 'detach' });
  }
}
```

**Step 2: Add IPC handler for `preview:open`**

Inside the `app.whenReady().then(async () => { ... })` block, after the existing `shell:open-path` handler (around line 835), add:

```typescript
ipcMain.handle('preview:open', (_event: Electron.IpcMainInvokeEvent, filePath: string, baseDir?: string) => {
  createPreviewWindow(filePath, baseDir);
});
```

**Step 3: Add `preview.open` to `electron/preload.ts`**

After the `dialog` section (line 18), add:

```typescript
preview: {
  open: (filePath: string, baseDir?: string) =>
    ipcRenderer.invoke('preview:open', filePath, baseDir),
},
```

**Step 4: Verify build**

Run: `npx tsc --noEmit`
Expected: No errors related to new code.

**Step 5: Commit**

```bash
git add electron/main.ts electron/preload.ts
git commit -m "feat: add IPC bridge for opening file preview in new window"
```

---

### Task 2: Add i18n keys

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Step 1: Add English key**

In `src/i18n/en.ts`, after the existing `preview.` keys (around line 291), add:

```typescript
'preview.openInNewWindow': 'Open in New Window',
```

**Step 2: Add Chinese key**

In `src/i18n/zh.ts`, in the matching location, add:

```typescript
'preview.openInNewWindow': '在新窗口中打开',
```

**Step 3: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat: add i18n keys for open in new window"
```

---

### Task 3: Create standalone preview page and component

**Files:**
- Create: `src/app/preview/page.tsx`
- Create: `src/components/preview/PreviewStandalone.tsx`

**Step 1: Create `src/components/preview/PreviewStandalone.tsx`**

This component is a self-contained file preview/edit UI. It mirrors the logic from PreviewPanel but without the resize handle, sidebar integration, or PanelContext:

```typescript
'use client';

import { useState, useEffect, useCallback } from 'react';
import { useTheme } from '@/components/layout/ThemeProvider';
import { SpinnerGap, FloppyDisk, Code, Eye, DotsThree, ArrowSquareOut, Copy, Check, File, FolderOpen } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from '@/components/ui/popover';
import { useFileEdit } from '@/hooks/useFileEdit';
import { useFileWatcher } from '@/hooks/useFileWatcher';
import { useTranslation } from '@/hooks/useTranslation';
import { EditView } from '@/components/layout/panels/EditView';
import {
  RenderedView,
  ImageView,
  PdfView,
  DocxView,
  UnsupportedView,
  isRenderable,
} from '@/components/layout/panels/PreviewViews';
import type { FilePreview } from '@/types';

export function PreviewStandalone({ filePath, baseDir }: { filePath: string; baseDir?: string }) {
  const { resolvedTheme } = useTheme();
  const { t } = useTranslation();
  const isDark = resolvedTheme === 'dark';
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [mdViewMode, setMdViewMode] = useState<'preview' | 'source'>('preview');
  const workingDir = baseDir || '';

  const {
    editMode,
    editContent,
    editLoading,
    editSaving,
    dirty,
    handleEnterEdit,
    handleSave,
    handleContentChange,
    resetEditState,
  } = useFileEdit({
    filePath,
    workingDirectory: workingDir,
  });

  const loadPreview = useCallback(async () => {
    if (!filePath) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await fetch(
        `/api/files/preview?path=${encodeURIComponent(filePath)}&maxLines=500${baseDir ? `&baseDir=${encodeURIComponent(baseDir)}` : ''}`
      );
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to load file');
      }
      const data = await res.json();
      setPreview(data.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load file');
    } finally {
      setLoading(false);
    }
  }, [filePath, baseDir]);

  useFileWatcher({
    filePath,
    baseDir,
    onChange: loadPreview,
    enabled: !!filePath && !editMode,
  });

  useEffect(() => {
    if (!preview || editMode || loading) return;
    if (preview.path !== filePath) return;
    if (preview.type === 'text' && !isRenderable(filePath)) {
      handleEnterEdit().catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load file');
      });
    }
  }, [preview, editMode, loading, filePath, handleEnterEdit]);

  useEffect(() => {
    if (!filePath) return;
    setMdViewMode('preview');
    resetEditState();
    loadPreview();
  }, [filePath, baseDir, resetEditState, loadPreview]);

  const handleSaveWrapper = async () => {
    try {
      await handleSave();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save file');
    }
  };

  const handleCopyContent = async () => {
    const text = editMode ? editContent : (preview?.content || filePath);
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleOpenInDefault = () => {
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(filePath);
    } else {
      fetch('/api/files/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath }),
      }).catch(() => {});
    }
  };

  const handleCopyPath = async () => {
    await navigator.clipboard.writeText(filePath);
  };

  const handleOpenInFileManager = () => {
    const lastSep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    const folderPath = lastSep >= 0 ? filePath.substring(0, lastSep) : filePath;
    if (window.electronAPI?.shell?.openPath) {
      window.electronAPI.shell.openPath(folderPath || filePath);
    } else {
      fetch('/api/files/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: folderPath || filePath }),
      }).catch(() => {});
    }
  };

  const isMarkdown = preview?.type === 'text' && isRenderable(filePath);
  const fileName = filePath.split(/[\\/]/).pop() || filePath;

  const handleMdViewModeChange = useCallback(async (mode: 'source' | 'preview') => {
    if (mode === mdViewMode) return;
    setMdViewMode(mode);
    if (mode === 'source') {
      try {
        await handleEnterEdit();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load file');
      }
    } else {
      resetEditState();
      loadPreview();
    }
  }, [mdViewMode, handleEnterEdit, resetEditState, loadPreview]);

  return (
    <div className="flex h-screen flex-col bg-background">
      {/* Drag region for macOS titlebar */}
      <div className="flex shrink-0 items-center gap-1 pl-16 pr-2 py-1.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium flex items-center gap-1.5">
            {fileName}
            {dirty && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded bg-status-warning" />}
          </p>
        </div>

        {isMarkdown && (
          <div className="flex items-center rounded-lg bg-muted/50 p-0.5">
            <Button
              variant="ghost"
              size="sm"
              className={`h-auto px-2 py-1 ${editMode || mdViewMode === 'source' ? 'bg-primary/10 text-primary' : ''}`}
              onClick={() => handleMdViewModeChange('source')}
            >
              <Code size={14} />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={`h-auto px-2 py-1 ${!editMode && mdViewMode === 'preview' ? 'bg-primary/10 text-primary' : ''}`}
              onClick={() => handleMdViewModeChange('preview')}
            >
              <Eye size={14} />
            </Button>
          </div>
        )}
        <Button variant="ghost" size="icon-sm" className="h-7 w-7" onClick={handleSaveWrapper} disabled={!dirty || editSaving}>
          <FloppyDisk size={14} />
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="h-7 w-7">
              <DotsThree size={14} />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-48 p-1">
            <PopoverClose asChild>
              <Button
                variant="ghost"
                className="w-full justify-between h-auto px-2 py-1.5 text-sm"
                onClick={handleOpenInDefault}
              >
                <span>{t('preview.openInDefault')}</span>
                <ArrowSquareOut size={14} className="text-muted-foreground" />
              </Button>
            </PopoverClose>
            <PopoverClose asChild>
              <Button
                variant="ghost"
                className="w-full justify-between h-auto px-2 py-1.5 text-sm"
                onClick={handleCopyContent}
              >
                <span>{copied ? t('cliTools.copy') : t('preview.copyContent')}</span>
                {copied ? (
                  <Check size={14} className="text-status-success-foreground" />
                ) : (
                  <Copy size={14} className="text-muted-foreground" />
                )}
              </Button>
            </PopoverClose>
            <div className="my-1 border-t border-border/40" />
            <PopoverClose asChild>
              <Button
                variant="ghost"
                className="w-full justify-between h-auto px-2 py-1.5 text-sm"
                onClick={handleCopyPath}
              >
                <span>{t('preview.copyPath')}</span>
                <File size={14} className="text-muted-foreground" />
              </Button>
            </PopoverClose>
            <PopoverClose asChild>
              <Button
                variant="ghost"
                className="w-full justify-between h-auto px-2 py-1.5 text-sm"
                onClick={handleOpenInFileManager}
              >
                <span>{t('preview.openInFileManager')}</span>
                <FolderOpen size={14} className="text-muted-foreground" />
              </Button>
            </PopoverClose>
          </PopoverContent>
        </Popover>
      </div>

      <div className="shrink-0 border-b border-border/40" />

      <div className="flex-1 min-h-0 overflow-auto">
        {editMode ? (
          <EditView
            key={`${filePath}-edit`}
            content={editContent}
            language={preview?.language}
            isDark={isDark}
            onChange={handleContentChange}
            onSave={handleSaveWrapper}
          />
        ) : editLoading ? (
          <div className="flex items-center justify-center py-12">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
          </div>
        ) : loading ? (
          <div className="flex items-center justify-center py-12">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
          </div>
        ) : error && filePath ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm text-destructive">{error}</p>
          </div>
        ) : preview ? (
          preview.type === 'unsupported' ? (
            <UnsupportedView preview={preview} />
          ) : preview.type === 'image' ? (
            <ImageView preview={preview} />
          ) : preview.type === 'pdf' ? (
            <PdfView preview={preview} />
          ) : preview.type === 'docx' ? (
            <DocxView preview={preview} />
          ) : preview.type === 'text' ? (
            isRenderable(filePath) && mdViewMode === 'preview' ? (
              <RenderedView content={preview.content!} filePath={filePath} baseDir={baseDir} />
            ) : null
          ) : null
        ) : null}
      </div>
    </div>
  );
}
```

**Step 2: Create `src/app/preview/page.tsx`**

```typescript
'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { SpinnerGap } from '@/components/ui/icon';
import { PreviewStandalone } from '@/components/preview/PreviewStandalone';

function PreviewContent() {
  const searchParams = useSearchParams();
  const filePath = searchParams.get('path');
  const baseDir = searchParams.get('baseDir') || undefined;

  if (!filePath) {
    return (
      <div className="flex h-screen items-center justify-center">
        <p className="text-sm text-muted-foreground">No file specified</p>
      </div>
    );
  }

  return <PreviewStandalone filePath={filePath} baseDir={baseDir} />;
}

export default function PreviewPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center">
          <SpinnerGap size={32} className="animate-spin text-muted-foreground" />
        </div>
      }
    >
      <PreviewContent />
    </Suspense>
  );
}
```

**Step 3: Verify build**

Run: `npx tsc --noEmit`
Expected: No errors.

**Step 4: Commit**

```bash
git add src/app/preview/page.tsx src/components/preview/PreviewStandalone.tsx
git commit -m "feat: add standalone preview page and component for pop-out window"
```

---

### Task 4: Add "Open in New Window" menu item to PreviewPanel

**Files:**
- Modify: `src/components/layout/panels/PreviewPanel.tsx`

**Step 1: Add import and handler**

Add `ArrowSquareOut` is already imported. Add `OpenInNewWindow` icon import — use `ArrowSquareOut` icon (already imported).

Add handler function after `handleOpenInFileManager` (line 216):

```typescript
const handleOpenInNewWindow = () => {
  if (window.electronAPI?.preview?.open) {
    window.electronAPI.preview.open(filePath, baseDir);
    handleClose();
  }
};
```

**Step 2: Add menu item in the Popover**

In the PopoverContent, after the "Open in Default App" button (line 301), add a new menu item:

```tsx
<PopoverClose asChild>
  <Button
    variant="ghost"
    className="w-full justify-between h-auto px-2 py-1.5 text-sm"
    onClick={handleOpenInNewWindow}
  >
    <span>{t('preview.openInNewWindow')}</span>
    <ArrowSquareOut size={14} className="text-muted-foreground" />
  </Button>
</PopoverClose>
```

Wait — `ArrowSquareOut` is already used for "Open in Default App". For visual distinction, we can keep the same icon (both involve opening externally). Or we could use a different icon. Let's keep `ArrowSquareOut` since it's semantically correct (opening in another window).

**Step 3: Verify lint + typecheck**

Run: `npm run lint && npm run typecheck`
Expected: Pass.

**Step 4: Commit**

```bash
git add src/components/layout/panels/PreviewPanel.tsx
git commit -m "feat: add Open in New Window menu item to preview panel"
```

---

### Task 5: Add TypeScript declaration for `electronAPI.preview`

**Files:**
- Modify: `src/types/electron.ts` (or wherever the `electronAPI` type is declared)

**Step 1: Find and update the type**

Search for the `electronAPI` type declaration and add:

```typescript
preview: {
  open: (filePath: string, baseDir?: string) => Promise<void>;
};
```

**Step 2: Verify typecheck**

Run: `npm run typecheck`
Expected: Pass.

**Step 3: Commit**

```bash
git add src/types/electron.ts
git commit -m "feat: add preview.open type to electronAPI declaration"
```
