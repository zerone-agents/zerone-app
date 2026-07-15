# Allow Refresh During Streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the legacy renderer unload guard so users can refresh while backend chat sessions continue streaming.

**Architecture:** Delete the single `AppShell` effect that registers `beforeunload` from `activeStreamingSessions`. Preserve the backend Runtime, WebSocket recovery, Electron window lifecycle, and every other consumer of active-session state.

**Tech Stack:** TypeScript strict mode, React 19, Electron 40, Node test runner.

## Global Constraints

- Do not change Electron close, quit, or server shutdown behavior.
- Do not change WebSocket reconnect or snapshot recovery behavior.
- Do not change backend SSE lifetime or watchdog behavior.
- Do not add a setting or replacement confirmation dialog.

---

### Task 1: Remove the streaming unload guard

**Files:**
- Modify: `src/components/layout/AppShell.tsx:177-187`
- Create: `src/__tests__/unit/app-shell-refresh.test.ts`

**Interfaces:**
- Consumes: the existing `AppShell` component.
- Produces: no new runtime interface; page refresh is no longer intercepted by streaming state.

- [ ] **Step 1: Write the failing regression test**

```typescript
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('AppShell does not block page refresh while sessions are streaming', () => {
  const source = readFileSync('src/components/layout/AppShell.tsx', 'utf8');
  assert.doesNotMatch(source, /beforeunload/);
  assert.doesNotMatch(source, /BeforeUnloadEvent/);
});
```

- [ ] **Step 2: Run the test and verify RED**

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/app-shell-refresh.test.ts
```

Expected: FAIL because `AppShell.tsx` currently contains `beforeunload` and `BeforeUnloadEvent`.

- [ ] **Step 3: Remove only the unload effect**

Delete this complete effect from `AppShell.tsx`:

```typescript
useEffect(() => {
  if (activeStreamingSessions.size === 0) return;
  const handler = (e: BeforeUnloadEvent) => {
    e.preventDefault();
    e.returnValue = '';
  };
  window.addEventListener('beforeunload', handler);
  return () => window.removeEventListener('beforeunload', handler);
}, [activeStreamingSessions]);
```

Do not change `activeStreamingSessions` because it still drives sidebar/session notifications and `effectiveStreamingSessionId`.

- [ ] **Step 4: Verify GREEN and full quality gates**

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/app-shell-refresh.test.ts
npm run test
npm run lint
git diff --check
```

Expected: focused test and full suite pass; lint and diff checks exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/components/layout/AppShell.tsx src/__tests__/unit/app-shell-refresh.test.ts
git commit -m "fix: allow refresh during active streams"
```
