# Preserve History During Stream Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep prior completed assistant messages visible when a new stream starts, preventing the conversation viewport from jumping.

**Architecture:** `MessageList` continues to render persisted messages and an independent `StreamingMessage` placeholder. The persisted-message mapping no longer treats the last historical assistant item as a duplicate merely because any stream is active.

**Tech Stack:** React 19, TypeScript, node:test, node:assert/strict.

## Global Constraints

- Keep WebSocket and backend stream protocol unchanged.
- Preserve existing automatic bottom-follow behavior for a newly submitted message and streaming placeholder.
- Use a focused node:test regression test before production code.

---

### Task 1: Preserve persisted assistant history during a new stream

**Files:**

- Modify: `src/components/chat/MessageList.tsx:74-108`
- Create: `src/__tests__/unit/message-list-stream-history.test.ts`

**Interfaces:**

- Consumes: `MessageList` receives `messages: Message[]` and `isStreaming: boolean`.
- Produces: Historical assistant messages render independently of the active streaming placeholder.

- [ ] **Step 1: Write the failing test**

```ts
test('does not hide the last persisted assistant message while streaming', () => {
  const source = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  assert.doesNotMatch(source, /isLast && \(isStreaming \|\| hasStreamSnapshot\)/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:unit -- src/__tests__/unit/message-list-stream-history.test.ts`

Expected: FAIL because `MessageList` currently suppresses the last persisted assistant message when `isStreaming` is true.

- [ ] **Step 3: Write minimal implementation**

Remove only the conditional `return null` for the final persisted assistant message; leave the separate streaming placeholder below the message list unchanged.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:unit -- src/__tests__/unit/message-list-stream-history.test.ts`

Expected: PASS.

- [ ] **Step 5: Verify the repository**

Run: `npm run test:unit && npm run typecheck && npm run lint && git diff --check`

Expected: all unit tests, typecheck, lint, and diff check pass.

- [ ] **Step 6: Commit**

Stage the component, regression test, design, and plan, then commit with `fix: preserve history when starting streams`.
