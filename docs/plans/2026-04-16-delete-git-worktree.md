# Delete GitWorktree Feature Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove GitWorktree management feature from Yi-One client - delete UI components, API routes, backend services, types, state, and translations.

**Architecture:** Delete 3 files, modify 8 files to remove all worktree references. Simple deletion task with no new functionality.

**Tech Stack:** React, Next.js App Router, TypeScript, SQLite

---

## Task 1: Delete GitWorktreeSection Component

**Files:**
- Delete: `src/components/git/GitWorktreeSection.tsx`

**Step 1: Delete the file**

```bash
rm src/components/git/GitWorktreeSection.tsx
```

**Step 2: Verify deletion**

```bash
ls src/components/git/GitWorktreeSection.tsx
```
Expected: "No such file or directory"

---

## Task 2: Delete useGitWorktrees Hook

**Files:**
- Delete: `src/hooks/useGitWorktrees.ts`

**Step 1: Delete the file**

```bash
rm src/hooks/useGitWorktrees.ts
```

**Step 2: Verify deletion**

```bash
ls src/hooks/useGitWorktrees.ts
```
Expected: "No such file or directory"

---

## Task 3: Delete Worktrees API Route

**Files:**
- Delete: `src/app/api/git/worktrees/route.ts`

**Step 1: Delete the file**

```bash
rm src/app/api/git/worktrees/route.ts
```

**Step 2: Verify directory is empty or delete it**

```bash
ls src/app/api/git/worktrees/
rmdir src/app/api/git/worktrees/
```
Expected: Directory removed

---

## Task 4: Remove Worktree from GitPanel

**Files:**
- Modify: `src/components/git/GitPanel.tsx`

**Step 1: Remove import**

Remove this line (line 11):
```typescript
import { GitWorktreeSection } from "./GitWorktreeSection";
```

**Step 2: Remove worktreeOpen state**

Remove this line (line 24):
```typescript
const [worktreeOpen, setWorktreeOpen] = useState(false);
```

**Step 3: Remove Worktree section**

Remove lines 88-97:
```typescript
      {/* Worktree section */}
      <CollapsibleSection
        title={t('git.worktreeSection')}
        open={worktreeOpen}
        onToggle={() => setWorktreeOpen(!worktreeOpen)}
      >
        <GitWorktreeSection
          cwd={workingDirectory}
        />
      </CollapsibleSection>
```

**Step 4: Run typecheck**

```bash
npm run typecheck
```
Expected: No errors

---

## Task 5: Remove Worktree Occupancy from GitBranchSelector

**Files:**
- Modify: `src/components/git/GitBranchSelector.tsx`

**Step 1: Remove Lock icon import**

Remove from imports (line 4):
```typescript
import { GitBranch, Check, Lock } from "@/components/ui/icon";
```
Change to:
```typescript
import { GitBranch, Check } from "@/components/ui/icon";
```

**Step 2: Remove isOccupied logic**

Remove these lines (lines 75-76):
```typescript
              const isOccupied = !!branch.worktreePath && !isCurrent;
              const disabled = dirty || isOccupied || isCurrent;
```
Replace with:
```typescript
              const disabled = dirty || isCurrent;
```

**Step 3: Remove lock icon rendering**

Remove this line (line 86):
```typescript
                  {isOccupied && <Lock size={12} className="text-muted-foreground shrink-0" />}
```

**Step 4: Remove occupied check in conditional rendering**

Change line 87 from:
```typescript
                  {!isCurrent && !isOccupied && <span className="w-3 shrink-0" />}
```
To:
```typescript
                  {!isCurrent && <span className="w-3 shrink-0" />}
```

**Step 5: Remove occupied label**

Remove lines 89-93:
```typescript
                  {isOccupied && (
                    <span className="ml-auto text-[10px] text-muted-foreground shrink-0">
                      {t('git.worktreeOccupied')}
                    </span>
                  )}
```

**Step 6: Remove isOccupied from dirty warning condition**

Change line 94-97 from:
```typescript
                  {dirty && !isCurrent && !isOccupied && (
```
To:
```typescript
                  {dirty && !isCurrent && (
```

**Step 7: Run typecheck**

```bash
npm run typecheck
```
Expected: No errors

---

## Task 6: Remove getWorktrees and worktreePath from git/service

**Files:**
- Modify: `src/lib/git/service.ts`

**Step 1: Remove GitWorktree import**

Remove `GitWorktree` from imports (line 3):
```typescript
import type { GitStatus, GitChangedFile, GitBranch, GitLogEntry, GitCommitDetail, GitWorktree } from '@/types';
```
Change to:
```typescript
import type { GitStatus, GitChangedFile, GitBranch, GitLogEntry, GitCommitDetail } from '@/types';
```

**Step 2: Remove worktreePath from branch format**

Change line 149 from:
```typescript
    ['branch', '-a', '--format=%(refname:short)\t%(upstream:short)\t%(worktreepath)'],
```
To:
```typescript
    ['branch', '-a', '--format=%(refname:short)\t%(upstream:short)'],
```

**Step 3: Remove worktreePath parsing**

Change lines 165-174 from:
```typescript
    const [name, upstream, worktreePath] = line.split('\t');
    // ...
      worktreePath: worktreePath?.trim() || '',
```
To:
```typescript
    const [name, upstream] = line.split('\t');
    // ...
      upstream: upstream?.trim() || '',
```

**Step 4: Remove getWorktrees function**

Delete lines 313-369 (the entire `getWorktrees` function).

**Step 5: Run typecheck**

```bash
npm run typecheck
```
Expected: No errors

---

## Task 7: Remove GitWorktree and worktreePath Types

**Files:**
- Modify: `src/types/index.ts`

**Step 1: Remove GitWorktree interface**

Delete lines 901-907:
```typescript
export interface GitWorktree {
  path: string;
  head: string;
  branch: string;
  bare: boolean;
  dirty: boolean;
}
```

**Step 2: Remove worktreePath from GitBranch**

Find and remove this field from `GitBranch` interface:
```typescript
  worktreePath: string;
```

**Step 3: Run typecheck**

```bash
npm run typecheck
```
Expected: No errors

---

## Task 8: Remove Worktree Tools from Permission Policy

**Files:**
- Modify: `src/lib/permission-policy.ts`

**Step 1: Remove EnterWorktree and ExitWorktree**

Change line 10-13 from:
```typescript
  medium: [
    'EnterWorktree', 'ExitWorktree',
    'TeamCreate', 'TeamDelete',
    'Edit', 'NotebookEdit', 'Config', 'SendMessage',
  ],
```
To:
```typescript
  medium: [
    'TeamCreate', 'TeamDelete',
    'Edit', 'NotebookEdit', 'Config', 'SendMessage',
  ],
```

**Step 2: Run typecheck**

```bash
npm run typecheck
```
Expected: No errors

---

## Task 9: Remove currentWorktreeLabel State from AppShell

**Files:**
- Modify: `src/components/layout/AppShell.tsx`
- Modify: `src/hooks/usePanel.ts`

**Step 1: Remove state from AppShell**

Remove line 111:
```typescript
  const [currentWorktreeLabel, setCurrentWorktreeLabel] = useState("");
```

**Step 2: Remove from context provider**

Remove these lines from the context value object:
```typescript
      currentWorktreeLabel,
      setCurrentWorktreeLabel,
```

**Step 3: Remove from dependency array**

Remove `currentWorktreeLabel` from the useMemo dependency array.

**Step 4: Remove type from usePanel**

Remove these lines from `usePanel.ts`:
```typescript
  currentWorktreeLabel: string;
  setCurrentWorktreeLabel: (label: string) => void;
```

**Step 5: Run typecheck**

```bash
npm run typecheck
```
Expected: No errors

---

## Task 10: Remove i18n Translations

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Step 1: Remove English translations**

Remove these lines from `en.ts`:
```typescript
  'git.worktreeOccupied': 'Occupied by worktree',
  'git.worktreeSection': 'Worktrees',
  'git.switchWorktree': 'Switch to this worktree',
```

Note: Also check if `git.current` exists and should be removed.

**Step 2: Remove Chinese translations**

Remove these lines from `zh.ts`:
```typescript
  'git.worktreeOccupied': '已被工作树占用',
  'git.worktreeSection': '工作树',
  'git.switchWorktree': '切换到此工作树',
```

Note: Also check if `git.current` exists and should be removed.

**Step 3: Run typecheck and lint**

```bash
npm run typecheck
npm run lint
```
Expected: No errors

---

## Task 11: Final Verification

**Step 1: Run all checks**

```bash
npm run typecheck
npm run lint
npm run test:unit
```
Expected: All pass

**Step 2: Manual verification (if dev server available)**

1. Start dev server: `npm run dev`
2. Open a project with git
3. Open Git Panel
4. Verify: Status, Branch, History sections work
5. Verify: No Worktree section visible
6. Verify: Branch selector shows branches without occupancy warnings

**Step 3: Commit all changes**

```bash
git add -A
git commit -m "refactor: remove GitWorktree feature

- Delete GitWorktreeSection.tsx, useGitWorktrees.ts, /api/git/worktrees route
- Remove worktree section from GitPanel
- Remove worktree occupancy logic from GitBranchSelector
- Remove getWorktrees() from git service
- Remove GitWorktree type and worktreePath from GitBranch
- Remove EnterWorktree/ExitWorktree from permission policy
- Remove currentWorktreeLabel state
- Remove worktree i18n translations"
```

---

## Summary

- **Files deleted:** 3 (GitWorktreeSection.tsx, useGitWorktrees.ts, worktrees/route.ts)
- **Files modified:** 8 (GitPanel, GitBranchSelector, git/service, types, permission-policy, AppShell, usePanel, i18n)
- **Lines removed:** ~150
- **Breaking changes:** None - just feature removal