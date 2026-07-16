# Stream Trace Log Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Silence routine `[stream-trace]` logging while preserving warning-level stream diagnostics.

**Architecture:** Each stream component retains its current data flow and state transitions. Delete only `console.log` calls beginning with `[stream-trace]`; leave every `console.warn` and `console.error` call intact. A static test protects the agreed logging boundary.

**Tech Stack:** TypeScript, React hooks, Node.js built-in test runner.

## Global Constraints

- Preserve runtime, WebSocket, queue, and UI-pump control flow.
- Remove only `[stream-trace]` `console.log` calls.
- Retain `[stream-trace]` `console.warn` calls for exceptional conditions and stale-generation protection.

---

### Task 1: Remove routine stream-trace logs

**Files:**
- Modify: `src/hooks/useStreamSubscription.ts`
- Modify: `src/lib/ws-server.ts`
- Modify: `src/lib/queue-drainer.ts`
- Modify: `src/lib/stream-registry.ts`
- Modify: `src/lib/stream-session-manager.ts`
- Modify: `src/lib/chat-websocket-client.ts`
- Create: `src/__tests__/unit/stream-trace-log-cleanup.test.ts`

**Interfaces:**
- Consumes: existing stream registry, session manager, WebSocket client/server, queue-drainer, and visible-session UI pump APIs.
- Produces: identical stream lifecycle behavior without routine trace logs; warning diagnostics remain available.

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/stream-trace-log-cleanup.test.ts`:

```ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const files = [
  'src/hooks/useStreamSubscription.ts',
  'src/lib/ws-server.ts',
  'src/lib/queue-drainer.ts',
  'src/lib/stream-registry.ts',
  'src/lib/stream-session-manager.ts',
  'src/lib/chat-websocket-client.ts',
];

test('stream trace keeps warnings but omits routine logs', () => {
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /console\.log\(\s*['\"]\[stream-trace\]/);
  }
  const clientSource = readFileSync('src/lib/chat-websocket-client.ts', 'utf8');
  assert.match(clientSource, /console\.warn\(\s*['\"]\[stream-trace\] ws close/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run `npm run test:unit`. Expected: the test fails because one or more routine `[stream-trace]` log calls are present.

- [ ] **Step 3: Write the minimal implementation**

Remove every `console.log` whose first argument begins with `[stream-trace]` from the six listed source files. Preserve all `console.warn` calls, including `ws close`, `ws error`, `ws connect failed`, stale/older generation drops, rejected snapshots, and missing runtime subscription.

- [ ] **Step 4: Run verification**

Run `npm run test:unit`, `npm run typecheck`, and `git diff --check`. Expected: all unit tests pass, TypeScript exits with code 0, and diff check produces no output.

- [ ] **Step 5: Commit**

Run `git add src/hooks/useStreamSubscription.ts src/lib/ws-server.ts src/lib/queue-drainer.ts src/lib/stream-registry.ts src/lib/stream-session-manager.ts src/lib/chat-websocket-client.ts src/__tests__/unit/stream-trace-log-cleanup.test.ts` and `git commit -m "chore: silence stream trace logs"`.
