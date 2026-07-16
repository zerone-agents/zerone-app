# Remove User Popover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the authenticated account/plan popover and make the sidebar user identity non-interactive.

**Architecture:** Replace `UserPopover` in `NavRail` with a small display-only identity component. Delete the now-unreachable popover component while retaining `useUserInfo()` for the identity display. Authentication remains in `AuthGuard`, untouched.

**Tech Stack:** React 19, TypeScript, Electron preload authentication API, node:test.

## Global Constraints

- Do not modify login, silent authentication, token refresh, or logout IPC.
- Do not render a dialog, popover, or plan/account UI after login or after clicking the identity display.
- Do not introduce a replacement logout control in the navigation rail.

---

### Task 1: Replace the interactive account trigger

**Files:**
- Modify: `src/components/layout/NavRail.tsx`
- Test: `src/__tests__/unit/user-popover-removal.test.ts`

**Interfaces:**
- Consumes: `useUserInfo()` from `src/hooks/useUserInfo.ts`.
- Produces: a display-only username/avatar area without an `onClick` handler.

- [x] **Step 1: Write the failing regression test**

```ts
assert.doesNotMatch(navRailSource, /UserPopover/);
assert.match(navRailSource, /useUserInfo/);
```

- [x] **Step 2: Run the test to verify it fails**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/user-popover-removal.test.ts
```

Expected: FAIL because `NavRail` still imports and renders `UserPopover`.

- [x] **Step 3: Implement the display-only identity area**

Replace the `<UserPopover />` mount with a non-button container that displays
the signed-in avatar and name using `useUserInfo()`. It must not own click
state and must not call login or logout.

- [x] **Step 4: Run the focused test to verify it passes**

Run the command from Step 2. Expected: PASS.

### Task 2: Delete the obsolete popover and validate the application

**Files:**
- Delete: `src/components/layout/UserPopover.tsx`
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`
- Modify: `docs/superpowers/plans/2026-07-16-remove-user-popover.md`

**Interfaces:**
- Removes the only `UserPopover` export and its portal-based account/plan UI.

- [x] **Step 1: Delete the component after its only import is removed**

Remove `src/components/layout/UserPopover.tsx`; it contains the user ID/email,
plan selection, upgrade consultation, and logout dialog content.

- [x] **Step 2: Search for residual references**

Run:

```bash
rg -n "UserPopover|workingTagline|upgradeConsult" src
```

Expected: no product-code matches outside the regression test.

- [x] **Step 3: Run verification**

Run:

```bash
npm run lint
npm run test
git diff --check
```

Expected: all commands exit successfully.

- [ ] **Step 4: Commit**

```bash
git add src/components/layout/NavRail.tsx src/components/layout/UserPopover.tsx src/__tests__/unit/user-popover-removal.test.ts docs/superpowers/plans/2026-07-16-remove-user-popover.md
git commit -m "refactor: remove user account popover"
```
