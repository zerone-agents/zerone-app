# Design: Delete Git Functionality and Dependency Check System

**Date:** 2026-04-16  
**Branch:** `delete-git-tree`  
**Status:** Approved

## Summary

Remove all Git-related functionality from Yi-One client, including the Git panel UI, Git API routes, Git hooks, Git service, and Git dependency checking. Since Git was the only dependency being checked, the entire dependency check system (SetupWizard, DependencyGuard, installers) can also be removed.

## Scope

### Part 1: Git Functionality (already partially done)

GitWorktree deletion was completed in commit `9ca9e2b`. Remaining Git deletion includes:

| Category | Files |
|----------|-------|
| **Components** | `src/components/git/` (7 files: GitPanel, GitBranchSelector, GitCommitDetailDialog, CommitDialog, GitHistorySection, GitStatusSection, GitCommitSection) |
| **API routes** | `src/app/api/git/` (7 routes: log, push, status, commit-detail, commit, branches, checkout) |
| **Service** | `src/lib/git/service.ts` |
| **Hooks** | `src/hooks/useGitStatus.ts`, `src/hooks/useGitBranches.ts`, `src/hooks/useGitLog.ts` |
| **Panel container** | `src/components/layout/panels/GitPanel.tsx` |
| **Installer** | `src/lib/installers/git-installer.ts`, `src/__tests__/unit/git-installer.test.ts` |

### Part 2: Dependency Check System

| Category | Files |
|----------|-------|
| **Components** | `src/components/setup-wizard/` (4 files: index.ts, SetupWizard.tsx, DependencyCheck.tsx, InstallProgress.tsx) |
| **Guard** | `src/components/layout/DependencyGuard.tsx` |
| **Manager** | `src/lib/dependency-manager.ts` |
| **Installers** | `src/lib/installers/` (3 files: types.ts, git-installer.ts, download.ts) |
| **Setup page** | `src/app/setup/page.tsx` |
| **API routes** | `src/app/api/setup/dependencies/route.ts`, `src/app/api/setup/dependencies/install/route.ts` |

### Files to Modify

| File | Changes |
|------|---------|
| `src/components/layout/AppShell.tsx` | Remove gitPanelOpen, useGitStatus, currentBranch, gitDirtyCount from state and context |
| `src/components/layout/PanelZone.tsx` | Remove GitPanelContainer import and conditional render |
| `src/components/layout/UnifiedTopBar.tsx` | Remove Git button (branch + dirty count), keep layout empty |
| `src/hooks/usePanel.ts` | Remove gitPanelOpen state definition |
| `src/types/index.ts` | Remove GitStatus, GitBranch, GitLogEntry, GitCommitDetail, GitChangedFile types |
| `src/types/electron.d.ts` | Remove hasGit field |
| `src/components/ui/icon.tsx` | Remove GitBranch, GitCommit icon exports (but keep Phosphor icons) |
| `src/lib/error-classifier.ts` | Remove Git installation hint in error message |
| `src/__tests__/helpers.ts` | Remove gitPanel helper function |
| `src/app/layout.tsx` | Remove DependencyGuard wrapper, render children directly |
| `src/i18n/en.ts` | Remove `git.*` (22 keys), `setup.wizard.*` (8 keys), `install.git.*` (6 keys), `topBar.git` |
| `src/i18n/zh.ts` | Same keys as en.ts |

### Files to Keep (non-Git, non-dependency-check)

| File | Reason |
|------|--------|
| `src/app/api/setup/route.ts` | Stores user setup state (provider/project configuration) |
| `src/app/api/setup/recent-projects/route.ts` | Recent project list functionality |

## UI Impact

- **UnifiedTopBar**: Git button removed, area left empty (no replacement)
- **PanelZone**: Git panel removed, only FileTree and Preview panels remain
- **AppShell**: No gitPanelOpen state, no git-related context values
- **Root layout**: No DependencyGuard, app loads directly without dependency check

## Data Flow Changes

Before:
```
App load → DependencyGuard → check /api/setup/dependencies → hasMissing? → redirect to /setup → SetupWizard → install Git → proceed to /chat
```

After:
```
App load → directly render children → no dependency check
```

## Migration Notes

- Existing users with `setup_completed=true` in DB will continue working
- New users skip dependency check entirely, go directly to chat
- No database schema changes required

## Testing

After deletion:
1. `npm run typecheck` - verify no type errors
2. `npm run lint` - verify no lint errors
3. `npm run test:unit` - verify tests pass (git-installer.test.ts deleted)
4. `npm run test:smoke` - verify UI renders without Git panel

## Risk Assessment

**Low risk** - pure deletion, no behavioral changes to other features.

## Acceptance Criteria

- [ ] All Git components, hooks, API routes, service deleted
- [ ] All dependency check components, installer system deleted
- [ ] AppShell, PanelZone, UnifiedTopBar, usePanel updated (no Git refs)
- [ ] Types, i18n, icon exports cleaned up
- [ ] Typecheck, lint, unit tests all pass
- [ ] Smoke test: app loads without Git panel, no console errors