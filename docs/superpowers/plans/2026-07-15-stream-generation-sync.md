# Stream Generation Synchronization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent late WebSocket frames from a completed request from blocking the next queued request in the same session.

**Architecture:** The WebSocket protocol labels all ordered runtime frames with `startedAt`. The frontend tracks the minimum expected generation timestamp per session and rejects older frames before they can update the sequence cursor.

**Tech Stack:** TypeScript, browser WebSocket client, Node `ws`, node:test.

## Global Constraints

- Keep `Reconnecting` reserved for real transport disconnects.
- Do not change stream persistence, SSE ingestion, or queue ordering.
- Use `node:test` and Electron-compatible unit test commands.

---

### Task 1: Reject stale frames before sequence advancement

**Files:**
- Modify: `src/lib/chat-websocket-client.ts`
- Modify: `src/lib/stream-session-manager.ts`
- Test: `src/__tests__/unit/chat-websocket-client.test.ts`

**Interfaces:**
- Produces: `resetChatWebSocketSequence(sessionId, minimumStartedAt?)` records the generation boundary.

- [ ] **Step 1: Write the failing test**

```ts
it('accepts a new generation sequence one after a late old-generation snapshot', async () => {
  // Receive seq 185 from startedAt 10, reset for startedAt 20,
  // then verify a late startedAt 10 frame cannot block seq 1 at startedAt 20.
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit -- src/__tests__/unit/chat-websocket-client.test.ts`

Expected: FAIL because the old frame restores the sequence cursor.

- [ ] **Step 3: Write minimal implementation**

```ts
const minimumStartedAt = expectedStartedAts.get(sessionId);
if (typeof message.startedAt === 'number' && minimumStartedAt && message.startedAt < minimumStartedAt) return;
```

Apply the check before `latestSequences.set`, and pass the local stream timestamp at generation creation.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:unit -- src/__tests__/unit/chat-websocket-client.test.ts`

Expected: PASS.

### Task 2: Label ordered UI events with their generation

**Files:**
- Modify: `src/lib/ws-server.ts`
- Modify: `src/types/index.ts`
- Test: `src/__tests__/unit/ws-server.test.ts`

**Interfaces:**
- Produces: event WebSocket frames with optional `startedAt: number`.

- [ ] **Step 1: Write the failing test**

```ts
assert.equal(JSON.parse(ws.sent[0]).startedAt, snapshot.startedAt);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit -- src/__tests__/unit/ws-server.test.ts`

Expected: FAIL because event frames omit `startedAt`.

- [ ] **Step 3: Write minimal implementation**

```ts
startedAt: registry.getSnapshot(sessionId)?.startedAt,
```

- [ ] **Step 4: Run focused and full verification**

Run: `npm run test:unit -- src/__tests__/unit/chat-websocket-client.test.ts src/__tests__/unit/ws-server.test.ts && npm run typecheck && npm run lint`

Expected: all commands exit zero.
