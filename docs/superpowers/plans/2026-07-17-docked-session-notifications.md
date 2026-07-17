# Docked Session Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send session notifications when Zerone is backgrounded or docked, including for the currently selected session.

**Architecture:** The renderer will request notifications for lifecycle events without using `document.hasFocus()`. The Electron main process will be the single authority that suppresses notifications only when its BrowserWindow is visible, not minimized, and focused.

**Tech Stack:** Electron 40, TypeScript, node:test.

## Global Constraints

- Do not show system notifications while the Zerone BrowserWindow is actually foregrounded.
- Treat minimized, hidden, blurred, and Docked windows as backgrounded.
- Preserve in-app notification queue behavior for background sessions.

---

### Task 1: Move native-notification suppression to Electron

**Files:**
- Create: `electron/window-foreground.ts`
- Modify: `electron/main.ts:1310-1326`
- Modify: `src/hooks/useSessionNotifications.ts:174-214`
- Create: `src/__tests__/unit/window-foreground.test.ts`

- [ ] **Step 1: Write a failing foreground-state test**

```ts
assert.equal(isWindowForeground(window({ focused: true, visible: true, minimized: false })), true);
assert.equal(isWindowForeground(window({ focused: false, visible: true, minimized: false })), false);
assert.equal(isWindowForeground(window({ focused: true, visible: true, minimized: true })), false);
assert.equal(isWindowForeground(window({ focused: true, visible: false, minimized: false })), false);
```

- [ ] **Step 2: Run it and confirm it fails because the helper does not exist**

Run: `npm run test:unit -- src/__tests__/unit/window-foreground.test.ts`

Expected: FAIL with a module-resolution error for `electron/window-foreground`.

- [ ] **Step 3: Add the pure state helper and use it at the IPC boundary**

```ts
export function isWindowForeground(window: BrowserWindowLike | null): boolean {
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused());
}

ipcMain.handle('notification:show', (_event, data) => {
  if (isWindowForeground(mainWindow)) return;
  // existing Notification creation remains unchanged
});
```

- [ ] **Step 4: Let all lifecycle notifications reach that IPC boundary**

Remove each `document.hasFocus()` return in `useSessionNotifications.ts` and the completion branch's active-session early return. Keep `isActiveSession` only for in-app queue decisions.

- [ ] **Step 5: Run static and unit verification**

Run: `npm run typecheck && npm run test:unit`

Expected: TypeScript succeeds and all unit tests pass.
