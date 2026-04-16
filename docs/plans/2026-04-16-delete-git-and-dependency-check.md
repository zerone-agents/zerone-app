# Delete Git and Dependency Check System Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove all Git functionality and dependency check system from Yi-One client.

**Architecture:** Pure deletion with cascading cleanup. Delete directories first, then modify files that reference deleted code. No new features added.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript

---

## Task 1: Delete Git Components Directory

**Files:**
- Delete: `src/components/git/` (entire directory)

**Step 1: Remove git components directory**

```bash
rm -rf src/components/git/
```

**Step 2: Verify deletion**

```bash
ls src/components/git/ 2>&1
```

Expected: "No such file or directory"

**Step 3: Commit**

```bash
git add -A
git commit -m "delete: remove src/components/git/ directory"
```

---

## Task 2: Delete Git API Routes

**Files:**
- Delete: `src/app/api/git/` (entire directory)

**Step 1: Remove git API directory**

```bash
rm -rf src/app/api/git/
```

**Step 2: Verify deletion**

```bash
ls src/app/api/git/ 2>&1
```

Expected: "No such file or directory"

**Step 3: Commit**

```bash
git add -A
git commit -m "delete: remove src/app/api/git/ routes"
```

---

## Task 3: Delete Git Library and Hooks

**Files:**
- Delete: `src/lib/git/` (entire directory)
- Delete: `src/hooks/useGitStatus.ts`
- Delete: `src/hooks/useGitBranches.ts`
- Delete: `src/hooks/useGitLog.ts`

**Step 1: Remove git lib directory**

```bash
rm -rf src/lib/git/
```

**Step 2: Remove git hooks**

```bash
rm src/hooks/useGitStatus.ts src/hooks/useGitBranches.ts src/hooks/useGitLog.ts
```

**Step 3: Verify deletion**

```bash
ls src/lib/git/ src/hooks/useGit*.ts 2>&1
```

Expected: "No such file or directory" for all

**Step 4: Commit**

```bash
git add -A
git commit -m "delete: remove git service and hooks"
```

---

## Task 4: Delete Git Panel Container

**Files:**
- Delete: `src/components/layout/panels/GitPanel.tsx`

**Step 1: Remove file**

```bash
rm src/components/layout/panels/GitPanel.tsx
```

**Step 2: Commit**

```bash
git add -A
git commit -m "delete: remove GitPanel container"
```

---

## Task 5: Delete Installers Directory

**Files:**
- Delete: `src/lib/installers/` (entire directory)
- Delete: `src/__tests__/unit/git-installer.test.ts`

**Step 1: Remove installers directory**

```bash
rm -rf src/lib/installers/
```

**Step 2: Remove git installer test**

```bash
rm src/__tests__/unit/git-installer.test.ts
```

**Step 3: Commit**

```bash
git add -A
git commit -m "delete: remove installers directory and git-installer test"
```

---

## Task 6: Delete Dependency Manager

**Files:**
- Delete: `src/lib/dependency-manager.ts`

**Step 1: Remove file**

```bash
rm src/lib/dependency-manager.ts
```

**Step 2: Commit**

```bash
git add -A
git commit -m "delete: remove dependency-manager"
```

---

## Task 7: Delete Setup Wizard Components

**Files:**
- Delete: `src/components/setup-wizard/` (entire directory)

**Step 1: Remove setup-wizard directory**

```bash
rm -rf src/components/setup-wizard/
```

**Step 2: Commit**

```bash
git add -A
git commit -m "delete: remove setup-wizard components"
```

---

## Task 8: Delete DependencyGuard

**Files:**
- Delete: `src/components/layout/DependencyGuard.tsx`

**Step 1: Remove file**

```bash
rm src/components/layout/DependencyGuard.tsx
```

**Step 2: Commit**

```bash
git add -A
git commit -m "delete: remove DependencyGuard"
```

---

## Task 9: Delete Setup Page and Dependencies API Routes

**Files:**
- Delete: `src/app/setup/page.tsx`
- Delete: `src/app/api/setup/dependencies/` (entire directory)

**Step 1: Remove setup page**

```bash
rm src/app/setup/page.tsx
```

**Step 2: Remove dependencies API routes**

```bash
rm -rf src/app/api/setup/dependencies/
```

**Step 3: Commit**

```bash
git add -A
git commit -m "delete: remove setup page and dependencies API"
```

---

## Task 10: Modify AppShell - Remove Git State

**Files:**
- Modify: `src/components/layout/AppShell.tsx`

**Step 1: Remove Git imports and state**

Remove from imports:
```typescript
// DELETE THIS LINE:
import { useGitStatus } from "@/hooks/useGitStatus";
```

Remove state variables (around line 106-119):
```typescript
// DELETE THESE LINES:
const [gitPanelOpen, setGitPanelOpen] = useState(false);
const { status: gitStatusFromHook } = useGitStatus(workingDirectory);
const currentBranch = gitStatusFromHook?.branch ?? "";
const gitDirtyCount = gitStatusFromHook?.changedFiles.filter(f => f.status !== 'untracked').length ?? 0;
```

Remove from context value (around line 343-350):
```typescript
// DELETE THESE LINES from contextValue:
gitPanelOpen,
setGitPanelOpen,
currentBranch,
gitDirtyCount,
```

Remove from useMemo deps (line 368):
```typescript
// DELETE these from deps array:
gitPanelOpen, currentBranch, gitDirtyCount,
```

**Step 2: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/components/layout/AppShell.tsx
git commit -m "refactor: remove git state from AppShell"
```

---

## Task 11: Modify PanelZone - Remove Git Panel

**Files:**
- Modify: `src/components/layout/PanelZone.tsx`

**Step 1: Remove Git imports and render**

Remove imports:
```typescript
// DELETE THIS LINE:
import { GitPanelContainer } from "./panels/GitPanel";
```

Remove from usePanel:
```typescript
// DELETE gitPanelOpen from destructuring:
const { previewOpen, previewFile, fileTreeOpen } = usePanel();
// DELETE gitPanelOpen from anyOpen:
const anyOpen = (previewOpen && !!previewFile) || fileTreeOpen;
```

Remove render:
```typescript
// DELETE THIS LINE:
{gitPanelOpen && <GitPanelContainer />}
```

**Step 2: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/components/layout/PanelZone.tsx
git commit -m "refactor: remove GitPanel from PanelZone"
```

---

## Task 12: Modify UnifiedTopBar - Remove Git Button

**Files:**
- Modify: `src/components/layout/UnifiedTopBar.tsx`

**Step 1: Remove Git imports**

Remove from icon imports (line 6):
```typescript
// DELETE GitBranch from imports:
import {
  Plus,
  Gear,
  MagnifyingGlass,
  ArrowsClockwise,
  SpinnerGap,
  // DELETE: GitBranch,
} from '@/components/ui/icon';
```

**Step 2: Remove Git state from usePanel**

Remove from destructuring (lines 34-37):
```typescript
// DELETE THESE:
gitPanelOpen,
setGitPanelOpen,
currentBranch,
gitDirtyCount,
```

**Step 3: Remove Git button JSX**

Remove entire Git button block (lines ~205-222):
```typescript
// DELETE THIS ENTIRE BLOCK:
<Button
  variant={gitPanelOpen ? "secondary" : "ghost"}
  size="sm"
  className={`h-7 gap-1 px-1.5 ${gitPanelOpen ? "" : "text-muted-foreground hover:text-foreground"}`}
  onClick={() => setGitPanelOpen(!gitPanelOpen)}
>
  <GitBranch size={16} />
  {currentBranch && (
    <span className="text-xs max-w-[100px] truncate">{currentBranch}</span>
  )}
  {gitDirtyCount > 0 && (
    <Badge variant="warning" className="ml-1 px-1.5 py-0.5 text-xs">
      {gitDirtyCount}
    </Badge>
  )}
</Button>
```

**Step 4: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 5: Commit**

```bash
git add src/components/layout/UnifiedTopBar.tsx
git commit -m "refactor: remove Git button from UnifiedTopBar"
```

---

## Task 13: Modify usePanel - Remove gitPanelOpen

**Files:**
- Modify: `src/hooks/usePanel.ts`

**Step 1: Remove gitPanelOpen from PanelState interface**

Remove from interface (line 17):
```typescript
// DELETE THIS LINE:
gitPanelOpen: boolean;
```

**Step 2: Remove from default state**

Remove from defaultPanelState (around line 30):
```typescript
// DELETE THIS LINE:
gitPanelOpen: false,
```

**Step 3: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 4: Commit**

```bash
git add src/hooks/usePanel.ts
git commit -m "refactor: remove gitPanelOpen from usePanel"
```

---

## Task 14: Modify types/index.ts - Remove Git Types

**Files:**
- Modify: `src/types/index.ts`

**Step 1: Remove Git type interfaces**

Delete these interfaces (lines 863-900):
```typescript
// DELETE ALL THESE:
export interface GitStatus {
  branch: string;
  ahead: number;
  behind: number;
  changedFiles: GitChangedFile[];
}

export interface GitChangedFile {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';
}

export interface GitBranch {
  name: string;
  current: boolean;
}

export interface GitLogEntry {
  sha: string;
  message: string;
  author: string;
  date: string;
}

export interface GitCommitDetail extends GitLogEntry {
  diff: string;
  stats: { additions: number; deletions: number };
}
```

**Step 2: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "refactor: remove Git types from types/index.ts"
```

---

## Task 15: Modify types/electron.d.ts - Remove hasGit

**Files:**
- Modify: `src/types/electron.d.ts`

**Step 1: Remove hasGit field**

Remove from interface (line 8):
```typescript
// DELETE THIS LINE:
hasGit?: boolean;
```

**Step 2: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/types/electron.d.ts
git commit -m "refactor: remove hasGit from electron types"
```

---

## Task 16: Modify icon.tsx - Remove Git Icon Exports

**Files:**
- Modify: `src/components/ui/icon.tsx`

**Step 1: Remove GitBranch and GitCommit from exports**

Remove from the export list (lines 48, 91):
```typescript
// DELETE GitBranch from Phosphor imports (around line 48)
// DELETE GitCommit from Phosphor imports (around line 91)
```

Note: Keep other Phosphor icons. Only remove GitBranch and GitCommit.

**Step 2: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/components/ui/icon.tsx
git commit -m "refactor: remove GitBranch and GitCommit from icon exports"
```

---

## Task 17: Modify layout.tsx - Remove DependencyGuard

**Files:**
- Modify: `src/app/layout.tsx`

**Step 1: Remove DependencyGuard import**

Remove import (line 7):
```typescript
// DELETE THIS LINE:
import { DependencyGuard } from "@/components/layout/DependencyGuard";
```

**Step 2: Remove DependencyGuard wrapper**

Replace the wrapped children with direct children (lines 58-60):
```typescript
// REPLACE THIS:
<DependencyGuard>
  {children}
</DependencyGuard>

// WITH THIS:
{children}
```

**Step 3: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 4: Commit**

```bash
git add src/app/layout.tsx
git commit -m "refactor: remove DependencyGuard from root layout"
```

---

## Task 18: Modify error-classifier.ts - Remove Git Hint

**Files:**
- Modify: `src/lib/error-classifier.ts`

**Step 1: Remove Git installation hint**

Remove or simplify the hint (line 82):
```typescript
// DELETE or simplify this hint:
actionHint: () => 'Install Git for Windows from https://git-scm.com/downloads and ensure bash.exe is on PATH.',
```

Change to generic message or remove this error category entirely if it's Git-specific.

**Step 2: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/lib/error-classifier.ts
git commit -m "refactor: remove Git installation hint from error-classifier"
```

---

## Task 19: Modify test helpers - Remove gitPanel

**Files:**
- Modify: `src/__tests__/helpers.ts`

**Step 1: Remove gitPanel helper function**

Remove the function (around line 164):
```typescript
// DELETE THIS ENTIRE FUNCTION:
export function gitPanel(page: Page): Locator {
  return page.locator('[data-testid="git-panel"]');
}
```

**Step 2: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/__tests__/helpers.ts
git commit -m "refactor: remove gitPanel helper from test helpers"
```

---

## Task 20: Modify i18n/en.ts - Remove Git and Setup Keys

**Files:**
- Modify: `src/i18n/en.ts`

**Step 1: Remove topBar.git key**

Remove (around line 675):
```typescript
// DELETE:
'topBar.git': 'Git',
```

**Step 2: Remove all git.* keys**

Remove lines 683-704:
```typescript
// DELETE ALL THESE:
'git.title': 'Git',
'git.commitAll': 'Commit All',
'git.commitAndPush': 'Commit & Push',
'git.commitMessage': 'Commit message...',
'git.noChanges': 'No changes',
'git.allCommitted': 'All changes committed',
'git.dirty': '{count} changed',
'git.ahead': '{count} ahead',
'git.behind': '{count} behind',
'git.branchSelector': 'Switch branch',
'git.dirtyWorkTree': 'Cannot switch — dirty working tree',
'git.commitDetail': 'Commit Detail',
'git.diff': 'Diff',
'git.stats': 'Stats',
'git.noBranch': 'No branch',
'git.notARepo': 'Not a Git repository',
'git.statusSection': 'Status',
'git.branchSection': 'Branches',
'git.historySection': 'History',
'git.untracked': '{count} untracked',
'git.loading': 'Loading...',
'git.refresh': 'Refresh',
'git.pushSuccess': 'Pushed successfully',
```

**Step 3: Remove setup.wizard.* keys**

Remove lines 279-286:
```typescript
// DELETE ALL THESE:
'setup.wizard.title': 'Dependency Check',
'setup.wizard.description': 'The following tools are required for Yi-One to function properly.',
'setup.wizard.checkFailed': 'Check failed',
'setup.wizard.installFailed': 'Install failed',
'setup.wizard.installMissing': 'Install Missing Tools',
'setup.wizard.installing': 'Installing...',
'setup.wizard.installed': 'Installed',
'setup.wizard.notInstalled': 'Not Installed',
'setup.wizard.enterMain': 'Enter Main UI',
```

**Step 4: Remove install.git.* keys**

Remove lines 263-274:
```typescript
// DELETE ALL THESE:
'install.git.macOSTutorial': '...',
'install.git.detectingPlatform': '...',
'install.git.downloading': '...',
'install.git.downloadComplete': '...',
'install.git.downloadFailed': '...',
'install.git.runningInstaller': '...',
'install.git.installFailed': '...',
'install.git.unsupportedPlatform': '...',
```

**Step 5: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 6: Commit**

```bash
git add src/i18n/en.ts
git commit -m "refactor: remove Git and setup wizard keys from en.ts"
```

---

## Task 21: Modify i18n/zh.ts - Remove Git and Setup Keys

**Files:**
- Modify: `src/i18n/zh.ts`

**Step 1: Remove all matching keys**

Remove same keys as en.ts (git.*, setup.wizard.*, install.git.*, topBar.git).

**Step 2: Verify typecheck**

```bash
npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/i18n/zh.ts
git commit -m "refactor: remove Git and setup wizard keys from zh.ts"
```

---

## Task 22: Final Verification

**Step 1: Run full typecheck**

```bash
npm run typecheck
```

Expected: PASS, no errors

**Step 2: Run lint**

```bash
npm run lint
```

Expected: PASS, no errors

**Step 3: Run unit tests**

```bash
npm run test:unit
```

Expected: All tests pass (git-installer.test.ts was deleted)

**Step 4: Run smoke test (requires dev server)**

```bash
npm run dev &
sleep 5
npm run test:smoke
```

Expected: UI renders without Git panel

**Step 5: Final commit (if any remaining changes)**

```bash
git status
git add -A
git commit -m "chore: final cleanup for Git and dependency check removal"
```

---

## Summary

- **Tasks 1-9**: Pure file/directory deletions
- **Tasks 10-21**: Modify existing files to remove Git references
- **Task 22**: Final verification and testing

Total: 22 tasks, ~10-15 minutes each, estimated ~3 hours total.

## Acceptance Criteria

- All Git and dependency check files deleted
- All references cleaned up
- Typecheck, lint, tests all pass
- App loads without errors
- No Git panel in UI