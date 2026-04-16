# Delete GitWorktree Feature

## Summary

Remove the GitWorktree (git worktree management) feature from Yi-One client. This includes UI components, API routes, backend services, types, state management, and i18n translations.

## Scope

### Files to Delete (3 files)

| File | Lines | Description |
|------|-------|-------------|
| `src/components/git/GitWorktreeSection.tsx` | 117 | Worktree panel component |
| `src/hooks/useGitWorktrees.ts` | 31 | Hook for fetching worktrees |
| `src/app/api/git/worktrees/route.ts` | 19 | API endpoint |

### Files to Modify (8 files)

| File | Modification |
|------|-------------|
| `src/components/git/GitPanel.tsx` | Remove `worktreeOpen` state and Worktree section |
| `src/lib/git/service.ts` | Remove `getWorktrees()` function (56 lines) + remove `worktreePath` parsing in `getBranches()` |
| `src/types/index.ts` | Remove `GitWorktree` interface; remove `worktreePath` field from `GitBranch` |
| `src/components/git/GitBranchSelector.tsx` | Remove `isOccupied` logic and lock icon display |
| `src/lib/permission-policy.ts` | Remove `EnterWorktree`, `ExitWorktree` from TOOL_RISK_LEVELS.medium |
| `src/components/layout/AppShell.tsx` | Remove `currentWorktreeLabel` state and setter |
| `src/hooks/usePanel.ts` | Remove `currentWorktreeLabel` type definition |
| `src/i18n/en.ts` | Remove `git.worktreeSection`, `git.switchWorktree`, `git.worktreeOccupied`, `git.current` |
| `src/i18n/zh.ts` | Remove corresponding Chinese translations |

## Design Details

### GitPanel Changes

Remove the Worktree collapsible section from GitPanel. The panel will have 3 sections remaining:
- Status section
- Branch section
- History section

### GitBranchSelector Changes

Currently shows a lock icon and "已被工作树占用" label when a branch is occupied by another worktree. This will be removed entirely. Users will no longer see worktree occupancy warnings.

### git/service.ts Changes

1. Remove `getWorktrees()` function (lines 313-369)
2. In `getBranches()`, change the git command format from:
   ```
   ['branch', '-a', '--format=%(refname:short)\t%(upstream:short)\t%(worktreepath)']
   ```
   to:
   ```
   ['branch', '-a', '--format=%(refname:short)\t%(upstream:short)']
   ```
3. Remove `worktreePath` parsing and assignment in the branch parsing logic

### State Management Cleanup

`currentWorktreeLabel` state was used to display worktree name in UI but never fully implemented. Remove from:
- `AppShell.tsx` - useState and context provider
- `usePanel.ts` - type definition

## Execution Order

1. Delete 3 files
2. Modify `GitPanel.tsx` - remove import and section
3. Modify `GitBranchSelector.tsx` - remove worktree occupancy logic
4. Modify `git/service.ts` - remove function and worktreePath parsing
5. Modify `types/index.ts` - remove types
6. Modify `permission-policy.ts` - remove tool names
7. Modify `AppShell.tsx` + `usePanel.ts` - remove state
8. Modify i18n files - remove translations

## Verification

- `npm run typecheck` - TypeScript compilation
- `npm run lint` - ESLint check
- Manual test: Open Git Panel, verify Status, Branch, History sections work correctly

## Impact

- ~150 lines of code removed
- Git Panel simplified to 3 sections
- Branch selector no longer shows worktree occupancy status
- No breaking changes to other features