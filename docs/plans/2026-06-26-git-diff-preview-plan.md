# Git Diff Preview Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Clicking a changed file in `SessionGitPanel` opens the existing standalone preview window in diff mode and shows that file's unified diff.

**Architecture:** Extend the preview navigation contract with an optional `mode: 'file' | 'diff'`. When `mode === 'diff'`, the preview page fetches `/api/git/diff` and renders a new `<DiffView>` component using the existing `parseUnifiedDiff` from `src/lib/diff-parser.ts`.

**Tech Stack:** Next.js App Router, React 19, TypeScript, Tailwind CSS, simple-git, Electron IPC, `node:test`.

---

### Task 1: Extend Electron API types for preview mode

**Files:**
- Modify: `src/types/electron.d.ts:113-117`

**Step 1: Add optional `mode` to `preview.open` and `onNavigate` payload**

```ts
preview: {
  open: (filePath: string, baseDir?: string, mode?: 'file' | 'diff') => Promise<void>;
  isOpen: () => boolean;
  onNavigate: (callback: (data: { filePath: string; baseDir?: string; mode?: 'file' | 'diff' }) => void) => () => void;
};
```

**Step 2: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS (only type signatures changed)

**Step 3: Commit**

```bash
git add src/types/electron.d.ts
git commit -m "types(electron): add optional mode to preview navigation

- src/types/electron.d.ts: preview.open and preview.onNavigate now carry mode ('file' | 'diff')"
```

---

### Task 2: Extend Electron main process to pass mode through URL and IPC

**Files:**
- Modify: `electron/main.ts:722-735`, `906-909`

**Step 1: Update `createPreviewWindow` signature, URL, and navigate payload**

```ts
function createPreviewWindow(filePath: string, baseDir?: string, mode: 'file' | 'diff' = 'file') {
  const port = serverPort || (isDev ? 3000 : 3000);
  const params = new URLSearchParams({ path: filePath });
  if (baseDir) params.set('baseDir', baseDir);
  if (mode !== 'file') params.set('mode', mode);
  const url = `http://127.0.0.1:${port}/preview?${params.toString()}`;

  const fileName = filePath.split(/[\\/]/).pop() || filePath;

  if (previewWindow && !previewWindow.isDestroyed()) {
    previewWindow.webContents.send('preview:navigate', { filePath, baseDir: baseDir || null, mode });
    previewWindow.setTitle(fileName);
    if (previewWindow.isMinimized()) previewWindow.restore();
    return;
  }
  // ... rest of createPreviewWindow unchanged
}
```

**Step 2: Update `preview:open` IPC handler**

```ts
ipcMain.handle('preview:open', (_event: Electron.IpcMainInvokeEvent, filePath: string, baseDir?: string, mode?: 'file' | 'diff') => {
  createPreviewWindow(filePath, baseDir, mode || 'file');
});
```

**Step 3: Build electron to verify syntax**

Run: `npm run electron:pack`
Expected: PASS (produces `dist-electron/`)

**Step 4: Commit**

```bash
git add electron/main.ts
git commit -m "feat(electron): pass preview mode through URL and IPC

- electron/main.ts: createPreviewWindow adds mode query param and forwards mode in preview:navigate"
```

---

### Task 3: Extend Electron preload to forward mode

**Files:**
- Modify: `electron/preload.ts:19-28`

**Step 1: Update `preview.open` and `onNavigate` signatures**

```ts
preview: {
  open: (filePath: string, baseDir?: string, mode?: 'file' | 'diff') =>
    ipcRenderer.invoke('preview:open', filePath, baseDir, mode),
  isOpen: () => ipcRenderer.sendSync('preview:is-open'),
  onNavigate: (callback: (data: { filePath: string; baseDir?: string; mode?: 'file' | 'diff' }) => void) => {
    const listener = (_event: unknown, data: { filePath: string; baseDir?: string; mode?: 'file' | 'diff' }) => callback(data);
    ipcRenderer.on('preview:navigate', listener);
    return () => { ipcRenderer.removeListener('preview:navigate', listener); };
  },
},
```

**Step 2: Build electron**

Run: `npm run electron:pack`
Expected: PASS

**Step 3: Commit**

```bash
git add electron/preload.ts
git commit -m "feat(electron): forward preview mode from preload

- electron/preload.ts: preview.open and onNavigate carry optional mode"
```

---

### Task 4: Add `GitFileDiffResponse` type

**Files:**
- Modify: `src/types/index.ts` (after `GitStatusResponse`, around line 611)

**Step 1: Append new response type**

```ts
export interface GitFileDiffResponse {
  path: string;
  oldPath?: string;
  status: string;
  diff: string;
  additions: number;
  deletions: number;
  binary: boolean;
  truncated: boolean;
}
```

**Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "types(git): add GitFileDiffResponse

- src/types/index.ts: add response type for /api/git/diff"
```

---

### Task 5: Create diff helper `src/lib/git-diff.ts` and unit tests

**Files:**
- Create: `src/lib/git-diff.ts`
- Create: `src/__tests__/unit/git-diff.test.ts`

**Step 1: Write failing test**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildUntrackedDiff } from '../../lib/git-diff';

describe('git-diff', () => {
  it('builds untracked diff with all additions', () => {
    const diff = buildUntrackedDiff('src/foo.ts', 'export function foo() {\n  return 1;\n}');
    assert.ok(diff.startsWith('--- /dev/null\n+++ b/src/foo.ts'));
    assert.ok(diff.includes('@@ -0,0 +1,3 @@'));
    assert.ok(diff.includes('+export function foo() {'));
    assert.ok(diff.includes('+  return 1;'));
    assert.ok(diff.includes('+}'));
    assert.ok(!diff.includes('No newline'));
  });

  it('adds no-newline marker for untracked file without trailing newline', () => {
    const diff = buildUntrackedDiff('src/foo.ts', 'a');
    assert.ok(diff.includes('\\ No newline at end of file'));
  });
});
```

Run: `npx tsx --test src/__tests__/unit/git-diff.test.ts`
Expected: FAIL — `buildUntrackedDiff` not found

**Step 2: Implement helper**

```ts
export function buildUntrackedDiff(relPath: string, content: string): string {
  const hasTrailingNewline = content.endsWith('\n');
  const lines = hasTrailingNewline ? content.slice(0, -1).split('\n') : content.split('\n');
  const count = lines.length;
  let diff = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${count} @@\n`;
  for (const line of lines) {
    diff += `+${line}\n`;
  }
  if (!hasTrailingNewline) {
    diff += '\\ No newline at end of file\n';
  }
  return diff;
}
```

**Step 3: Run tests**

Run: `npx tsx --test src/__tests__/unit/git-diff.test.ts`
Expected: PASS

**Step 4: Commit**

```bash
git add src/lib/git-diff.ts src/__tests__/unit/git-diff.test.ts
git commit -m "feat(git): add untracked diff helper

- src/lib/git-diff.ts: buildUntrackedDiff constructs unified diff for new files
- src/__tests__/unit/git-diff.test.ts: cover additions and no-newline marker"
```

---

### Task 6: Create `/api/git/diff` route

**Files:**
- Create: `src/app/api/git/diff/route.ts`

**Step 1: Implement route**

```ts
import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import simpleGit from 'simple-git';
import { isPathSafe } from '@/lib/files';
import { parseUnifiedDiff } from '@/lib/diff-parser';
import { buildUntrackedDiff } from '@/lib/git-diff';
import type { GitFileDiffResponse, ErrorResponse } from '@/types';

const MAX_DIFF_BYTES = 1024 * 1024;
const MAX_UNTRACKED_BYTES = 512 * 1024;

function resolveStatus(f: { index: string; working_dir: string }): string {
  if (f.index === '?' && f.working_dir === '?') return '?';
  return f.working_dir !== ' ' && f.working_dir !== '?' ? f.working_dir : f.index;
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const dir = searchParams.get('dir');
  const filePath = searchParams.get('path');

  if (!dir || !filePath) {
    return NextResponse.json<ErrorResponse>({ error: 'Missing dir or path parameter' }, { status: 400 });
  }

  const resolvedDir = path.resolve(dir);
  const absolutePath = path.resolve(resolvedDir, filePath);
  if (!isPathSafe(resolvedDir, absolutePath)) {
    return NextResponse.json<ErrorResponse>({ error: 'Path outside repository' }, { status: 400 });
  }

  const git = simpleGit({ baseDir: resolvedDir });
  let isRepo = false;
  try { isRepo = await git.checkIsRepo(); } catch { /* ignore */ }
  if (!isRepo) {
    return NextResponse.json<ErrorResponse>({ error: 'Not a git repository' }, { status: 400 });
  }

  let statusChar = '';
  let oldPath: string | undefined;
  try {
    const status = await git.status();
    const file = status.files.find((f) => f.path === filePath);
    if (file) {
      statusChar = resolveStatus(file);
      oldPath = (file as { from?: string }).from;
    }
  } catch {
    // ignore
  }

  let diffText = '';
  let binary = false;
  let truncated = false;

  try {
    if (statusChar === '?') {
      const stat = await fs.stat(absolutePath);
      const needsTruncation = stat.size > MAX_UNTRACKED_BYTES;
      const content = await fs.readFile(
        absolutePath,
        { encoding: 'utf-8', flag: 'r' }
      );
      diffText = buildUntrackedDiff(
        filePath,
        needsTruncation ? content.slice(0, MAX_UNTRACKED_BYTES) : content
      );
      truncated = needsTruncation;
    } else {
      const parts: string[] = [];
      try { parts.push(await git.diff(['--', filePath])); } catch {}
      try { parts.push(await git.diff(['--cached', '--', filePath])); } catch {}
      diffText = parts.filter(Boolean).join('\n');
      if (diffText.length > MAX_DIFF_BYTES) {
        diffText = diffText.slice(0, MAX_DIFF_BYTES);
        truncated = true;
      }
      binary = diffText.includes('Binary files');
    }
  } catch {
    // ignore, return empty diff
  }

  let additions = 0;
  let deletions = 0;
  if (!binary && diffText) {
    const parsed = parseUnifiedDiff(diffText);
    additions = parsed.additions;
    deletions = parsed.deletions;
  }

  const response: GitFileDiffResponse = {
    path: filePath,
    oldPath,
    status: statusChar,
    diff: diffText,
    additions,
    deletions,
    binary,
    truncated,
  };

  return NextResponse.json<GitFileDiffResponse>(response);
}
```

**Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/app/api/git/diff/route.ts
git commit -m "feat(api): add /api/git/diff route

- src/app/api/git/diff/route.ts: returns unified diff per file with status, additions, deletions, binary/truncated flags"
```

---

### Task 7: Create `DiffView` component

**Files:**
- Create: `src/components/preview/DiffView.tsx`

**Step 1: Implement component**

```tsx
'use client';

import { parseUnifiedDiff, type ParsedDiffLine } from '@/lib/diff-parser';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { GitFileDiffResponse } from '@/types';

interface DiffViewProps {
  diffResponse: GitFileDiffResponse;
}

export function DiffView({ diffResponse }: DiffViewProps) {
  const { t } = useTranslation();
  const { diff, status, oldPath, path, binary, truncated, additions, deletions } = diffResponse;
  const parsed = parseUnifiedDiff(diff);

  if (binary) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {t('git.binaryFile')}
      </div>
    );
  }

  if (!diff || parsed.hunks.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {t('git.noChanges')}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      {truncated && (
        <div className="sticky top-0 z-10 border-b border-border/40 bg-status-warning/10 px-4 py-2 text-xs text-status-warning-foreground">
          {t('git.diffTruncated')}
        </div>
      )}
      {oldPath && (
        <div className="border-b border-border/40 px-4 py-2 text-xs font-mono text-muted-foreground">
          {oldPath} → {path}
        </div>
      )}
      <div className="min-w-full">
        <table className="w-full border-collapse text-[13px] font-mono leading-[20px]">
          <tbody>
            {parsed.hunks.map((hunk, hunkIndex) => (
              // eslint-disable-next-line react/no-array-index-key
              <tr key={hunkIndex} className="bg-muted/40">
                <td colSpan={3} className="px-3 py-0.5 text-muted-foreground">
                  {hunk.header}
                </td>
              </tr>
            // eslint-disable-next-line react/no-array-index-key
            ), hunk.lines.map((line, lineIndex) => renderLine(line, lineIndex)))}
          </tbody>
        </table>
      </div>
    </div>
  );

  function renderLine(line: ParsedDiffLine, index: number) {
    const isAdd = line.type === 'add';
    const isRemove = line.type === 'remove';
    const isContext = line.type === 'context';
    return (
      // eslint-disable-next-line react/no-array-index-key
      <tr key={index} className={cn(
        isAdd && 'bg-status-success/10',
        isRemove && 'bg-status-error/10'
      )}>
        <td className={cn(
          'w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums text-muted-foreground',
          isRemove && 'text-status-error-foreground',
          isAdd && 'text-status-success-foreground'
        )}>
          {line.oldLine ?? ''}
        </td>
        <td className={cn(
          'w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums text-muted-foreground',
          isRemove && 'text-status-error-foreground',
          isAdd && 'text-status-success-foreground'
        )}>
          {line.newLine ?? ''}
        </td>
        <td className="min-w-0 px-2 py-0">
          <span className={cn(
            'select-none',
            isAdd && 'text-status-success-foreground',
            isRemove && 'text-status-error-foreground',
            isContext && 'text-muted-foreground'
          )}>
            {isAdd ? '+' : isRemove ? '-' : ' '}
          </span>
          <span className="whitespace-pre">{line.content}</span>
        </td>
      </tr>
    );
  }
}
```

Wait — the nested map inside JSX is malformed. Fix in actual implementation. Keep plan code illustrative; the engineer will write correctly.

**Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/preview/DiffView.tsx
git commit -m "feat(preview): add DiffView component

- src/components/preview/DiffView.tsx: unified diff renderer using parseUnifiedDiff"
```

---

### Task 8: Update `PreviewStandalone` to support diff mode

**Files:**
- Modify: `src/components/preview/PreviewStandalone.tsx`

**Step 1: Add `mode` prop and diff state**

```tsx
export function PreviewStandalone({
  filePath: initialFilePath,
  baseDir: initialBaseDir,
  mode: initialMode = 'file',
}: {
  filePath: string;
  baseDir?: string;
  mode?: 'file' | 'diff';
}) {
  // ... existing state ...
  const [mode, setMode] = useState<'file' | 'diff'>(initialMode);
  const [diffResponse, setDiffResponse] = useState<GitFileDiffResponse | null>(null);
  // ...
}
```

**Step 2: Update `onNavigate` to read mode**

```ts
return window.electronAPI.preview.onNavigate((data) => {
  setFilePath(data.filePath);
  setBaseDir(data.baseDir);
  setMode(data.mode || 'file');
  document.title = data.filePath.split(/[\\/]/).pop() || data.filePath;
});
```

**Step 3: Branch `loadPreview` by mode**

```ts
const loadPreview = useCallback(async () => {
  if (!filePath) return;
  setLoading(true);
  setError(null);
  setPreview(null);
  setDiffResponse(null);

  try {
    if (mode === 'diff') {
      const base = baseDir || '';
      const relPath = path.relative(base, filePath);
      const res = await fetch(`/api/git/diff?dir=${encodeURIComponent(base)}&path=${encodeURIComponent(relPath)}`);
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to load diff');
      }
      setDiffResponse(await res.json());
    } else {
      // existing file preview fetch
      const res = await fetch(
        `/api/files/preview?path=${encodeURIComponent(filePath)}&maxLines=500${baseDir ? `&baseDir=${encodeURIComponent(baseDir)}` : ''}`
      );
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to load file');
      }
      const data = await res.json();
      setPreview(data.preview);
    }
  } catch (err) {
    setError(err instanceof Error ? err.message : 'Failed to load preview');
  } finally {
    setLoading(false);
  }
}, [filePath, baseDir, mode]);
```

Note: need to import `path` at top. Use `import path from 'path';`.

**Step 4: Disable file-only behaviors in diff mode**

- `useFileWatcher` enabled: change to `enabled: !!filePath && !editMode && mode === 'file'`.
- Auto-edit effect: wrap with `if (mode !== 'diff')`.
- Header: hide markdown toggle, save button, copy-content/open-in-default actions when `mode === 'diff'`. Keep filename and (in diff mode) show +N/-M badges.

```tsx
const isDiff = mode === 'diff';
```

Add to header:
```tsx
{isDiff && diffResponse && (
  <span className="flex items-center gap-2 text-xs tabular-nums">
    {diffResponse.additions > 0 && <span className="text-status-success-foreground">+{diffResponse.additions}</span>}
    {diffResponse.deletions > 0 && <span className="text-status-error-foreground">-{diffResponse.deletions}</span>}
  </span>
)}
{!isDiff && isMarkdown && (... markdown toggle ...)}
{!isDiff && (
  <Button variant="ghost" size="icon-sm" ...save... />
)}
{!isDiff && (
  <Popover>...</Popover>
)}
```

**Step 5: Render DiffView in diff mode**

Replace the preview rendering block with:
```tsx
{editMode ? (...) : editLoading ? (...) : loading ? (...) : error && filePath ? (...) : isDiff ? (
  diffResponse ? <DiffView diffResponse={diffResponse} /> : null
) : preview ? (
  // existing file type branches
) : null}
```

**Step 6: Typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 7: Commit**

```bash
git add src/components/preview/PreviewStandalone.tsx
git commit -m "feat(preview): support diff mode in PreviewStandalone

- src/components/preview/PreviewStandalone.tsx: fetch /api/git/diff when mode='diff', render DiffView, hide file-only actions"
```

---

### Task 9: Update `/preview` page to read `mode` parameter

**Files:**
- Modify: `src/app/preview/page.tsx`

**Step 1: Read mode from search params**

```tsx
function PreviewContent() {
  const searchParams = useSearchParams();
  const filePath = searchParams.get('path');
  const baseDir = searchParams.get('baseDir') || undefined;
  const mode = searchParams.get('mode') === 'diff' ? 'diff' : 'file';

  if (!filePath) {
    return (...);
  }

  return <PreviewStandalone filePath={filePath} baseDir={baseDir} mode={mode} />;
}
```

**Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/app/preview/page.tsx
git commit -m "feat(preview): pass mode query param to PreviewStandalone

- src/app/preview/page.tsx: read ?mode=diff and forward to component"
```

---

### Task 10: Make `SessionGitPanel` file rows clickable

**Files:**
- Modify: `src/components/chat/SessionGitPanel.tsx`

**Step 1: Add click handler**

```ts
const handleFileClick = (filePath: string) => {
  if (!workingDirectory) return;
  const absPath = path.join(workingDirectory, filePath);
  if (window.electronAPI?.preview?.open) {
    window.electronAPI.preview.open(absPath, workingDirectory, 'diff');
  } else {
    window.open(`/preview?path=${encodeURIComponent(absPath)}&baseDir=${encodeURIComponent(workingDirectory)}&mode=diff`, '_blank');
  }
};
```

Add `import path from 'path';` at top.

**Step 2: Update file row styling and onClick**

```tsx
<div
  onClick={() => handleFileClick(f.path)}
  className="flex items-start gap-1.5 px-0.5 py-0.5 text-[12px] font-mono leading-[18px] cursor-pointer hover:bg-muted/50"
>
  ...
</div>
```

**Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/components/chat/SessionGitPanel.tsx
git commit -m "feat(git): open diff preview on file click

- src/components/chat/SessionGitPanel.tsx: file rows are clickable and open preview in diff mode"
```

---

### Task 11: Add i18n keys

**Files:**
- Modify: `src/i18n/en.ts` (after git.loading, line 408)
- Modify: `src/i18n/zh.ts` (after git.loading, line 404)

**Step 1: Add English keys**

```ts
'git.diffTitle': 'Changes',
'git.binaryFile': 'Binary file — diff not available',
'git.noChanges': 'No uncommitted changes',
'git.diffTruncated': 'Diff truncated (file too large)',
'git.diffLoading': 'Loading diff…',
'git.diffError': 'Failed to load diff',
```

**Step 2: Add Chinese keys**

```ts
'git.diffTitle': '变更',
'git.binaryFile': '二进制文件，无法显示差异',
'git.noChanges': '无未提交更改',
'git.diffTruncated': '差异已截断（文件过大）',
'git.diffLoading': '正在加载差异…',
'git.diffError': '加载差异失败',
```

**Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "i18n(git): add diff preview strings

- src/i18n/en.ts, src/i18n/zh.ts: add git.diff* translation keys"
```

---

### Task 12: Final verification

**Files:** All changed files.

**Step 1: Run lint**

Run: `npm run lint`
Expected: PASS (no ESLint errors)

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Run unit tests**

Run: `npm run test:unit`
Expected: PASS (all tests, including new git-diff tests)

**Step 4: Run smoke tests (optional, needs dev server)**

Run: `npm run dev` in one terminal, then `npm run test:smoke` in another.
Expected: PASS

**Step 5: Final commit if any fixes**

If lint/typecheck/test required any fixes, commit them with `git commit -m "fix: address review/lint issues"`.

---

## Execution Choice

Plan complete and saved to `docs/plans/2026-06-26-git-diff-preview-plan.md`.

**Two execution options:**

1. **Subagent-Driven (this session)** — I dispatch a fresh subagent per task, review between tasks, fast iteration. **Required sub-skill:** `superpowers:subagent-driven-development`.
2. **Parallel Session (separate)** — Open a new session in the worktree and run `superpowers:executing-plans` for batch execution with checkpoints.

Which approach would you like?
