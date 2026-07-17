# Packaged Runtime Lockdown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Disable browser refresh and developer tools only in packaged Zerone builds while leaving development behavior and in-app refresh unchanged.

**Architecture:** `electron/main.ts` already derives `isDev` from `app.isPackaged` and owns the BrowserWindow and application menu. Use that single flag to omit release-only menu entries, disable DevTools at BrowserWindow creation, and cancel browser-level reload accelerators before Chromium handles them.

**Tech Stack:** Electron 40, TypeScript, node:test.

## Global Constraints

- Packaged builds are identified by `app.isPackaged`; development builds retain all current developer conveniences.
- Do not affect application-level data refreshes such as file-tree events and `router.refresh()`.
- Do not alter unrelated uncommitted work.

---

### Task 1: Lock down the packaged BrowserWindow

**Files:**
- Modify: `electron/main.ts:606-705`
- Create: `src/__tests__/unit/packaged-runtime-lockdown.test.ts`

**Interfaces:**
- Consumes: `isDev = !app.isPackaged` in `electron/main.ts`.
- Produces: a BrowserWindow configuration and View menu that expose reload/DevTools only during development.

- [ ] **Step 1: Write the failing source-contract test**

```ts
test('keeps reload and DevTools available only in development', () => {
  const source = readFileSync(join(process.cwd(), 'electron/main.ts'), 'utf8');
  assert.match(source, /devTools:\s*isDev/);
  assert.match(source, /mainWindow\.webContents\.on\('before-input-event'/);
  assert.match(source, /!isDev \? \[\] : \[/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm run test:unit -- src/__tests__/unit/packaged-runtime-lockdown.test.ts`

Expected: FAIL because the BrowserWindow does not set `devTools`, no `before-input-event` handler exists, and menu entries are unconditional.

- [ ] **Step 3: Write the minimal Electron implementation**

```ts
webPreferences: {
  devTools: isDev,
  // existing settings retained
}

mainWindow.webContents.on('before-input-event', (event, input) => {
  if (!isDev && (input.key === 'F5' || ((input.control || input.meta) && input.key.toLowerCase() === 'r'))) {
    event.preventDefault();
  }
});

submenu: [
  ...developmentViewMenuItems,
  ...(isDev ? [{ type: 'separator' as const }] : []),
  // existing zoom/fullscreen entries retained
]
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm run test:unit -- src/__tests__/unit/packaged-runtime-lockdown.test.ts`

Expected: PASS.

- [ ] **Step 5: Run focused static verification**

Run: `npm run typecheck && npm run test:unit`

Expected: TypeScript succeeds and all unit tests pass.

- [ ] **Step 6: Commit when requested**

```bash
git add electron/main.ts src/__tests__/unit/packaged-runtime-lockdown.test.ts docs/superpowers/plans/2026-07-16-packaged-runtime-lockdown.md
git commit -m "fix: lock down packaged runtime controls"
```
