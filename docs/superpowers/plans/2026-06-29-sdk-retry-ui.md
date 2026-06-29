# SDK Retry Event UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface SDK `system/retry` events as an inline banner in the chat streaming UI, with automatic clearing of stale partial text when the SDK retries.

**Architecture:** Mirror the existing `warning` system event pipeline end-to-end. The SDK retry event flows: `systemHandler` (server) → `status` SSE with `title:'Retrying'` → `handleSSEEvent` (client transport, resets accumulator) → `onRetry` callback → `handleRetry` (state mutation, clears text + upserts banner) → existing `warning` block render. A `clearRetryBannerIfAny` helper removes the banner when new text resumes or a terminal event fires.

**Tech Stack:** TypeScript, Next.js 16, React 19, `node:test` + `node:assert/strict` for unit tests.

**Spec:** `docs/superpowers/specs/2026-06-29-sdk-retry-ui-design.md`

---

## File Structure

| File | Responsibility | Action |
|---|---|---|
| `src/lib/agent-client/stream-handlers.ts` | Server-side SDK event → SSE bridge. `systemHandler` converts SDK messages to `SSEEvent`s. | Modify: add `retry` branch |
| `src/hooks/useSSEStream/event-handlers.ts` | Client-side SSE event dispatcher. `handleSSEEvent` routes SSE events to callbacks. | Modify: add `onRetry` to `SSECallbacks`, detect retry in `status` case, return `''` to reset accumulator |
| `src/hooks/useSSEStream.ts` | React hook wrapping `consumeSSEStream`. Proxies callbacks through a ref. | Modify: proxy `onRetry` |
| `src/lib/stream-session-manager/stream-blocks.ts` | Pure state mutation helpers for `ActiveStream`. | Modify: add `isRetrying` field, `handleRetry()`, `clearRetryBannerIfAny()` |
| `src/lib/stream-session-manager/event-handlers.ts` | `SSECallbacks` implementation. Mutates `ActiveStream` via helpers. | Modify: implement `onRetry`, wire `clearRetryBannerIfAny` into `onText`/`onResult`/`onError`/`onStopped` |
| `src/__tests__/unit/retry-event.test.ts` | Unit tests for retry event handling. | Create |

**Not touched:** `StreamingMessage.tsx` (existing `warning` render reused), `_stream-collector.ts` (only persists `title==='Warning'`), `types/index.ts` (`StreamingBlock` already has `'warning'` type), i18n files (SDK message passed raw).

---

## Critical Implementation Note

There are **two independent text accumulators** that both need resetting on retry:

1. **Transport-layer**: `consumeSSEStream` in `useSSEStream.ts:11` maintains a local `let accumulated = ''`. `handleSSEEvent` returns the new accumulated value, which updates this variable. On retry, `handleSSEEvent` must `return ''` so the transport accumulator resets. Without this, new partial text concatenates with stale text.

2. **State-layer**: `stream.accumulatedText` in `ActiveStream`. `handleRetry` resets this to `''` and removes existing `text` blocks so a re-render between retry and next text doesn't show stale content.

Both resets are required. The transport reset happens in Task 2; the state reset happens in Task 3.

---

## Task 1: Server-side — systemHandler emits retry SSE

**Files:**
- Modify: `src/lib/agent-client/stream-handlers.ts:284-293` (after the `warning` branch)
- Test: `src/__tests__/unit/retry-event.test.ts`

- [ ] **Step 1: Create test file with failing test for systemHandler retry branch**

Create `src/__tests__/unit/retry-event.test.ts`:

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { systemHandler } from '../../lib/agent-client/stream-handlers';
import type { StreamContext } from '../../lib/agent-client/stream-handlers';
import type { SSEEvent } from '../../types';

function makeCtx(): { ctx: StreamContext; events: SSEEvent[] } {
  const events: SSEEvent[] = [];
  const ctx = {
    enqueue: (e: SSEEvent) => events.push(e),
    sessionId: 'test-session',
    agentRef: { current: null },
    agentOptions: {} as never,
    providerId: 'test',
    telegramOpts: {} as never,
  } as unknown as StreamContext;
  return { ctx, events };
}

describe('systemHandler retry branch', () => {
  it('emits a status SSE with title Retrying for retry subtype', () => {
    const { ctx, events } = makeCtx();
    const message = { type: 'system', subtype: 'retry', message: 'LLM 连接中断，正在重试 (1)' };
    systemHandler(message, ctx);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'status');
    const data = JSON.parse(events[0].data);
    assert.equal(data.title, 'Retrying');
    assert.equal(data.notification, true);
    assert.equal(data.message, 'LLM 连接中断，正在重试 (1)');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/retry-event.test.ts`
Expected: FAIL — the `retry` subtype falls through silently; `events.length` is 0.

> **Fallback:** If `npx tsx --test` crashes on imports (native modules / path aliases), use `npm run test:unit` instead. The retry test doesn't touch native modules, so tsx should work.

- [ ] **Step 3: Implement the retry branch in systemHandler**

In `src/lib/agent-client/stream-handlers.ts`, find the `warning` branch (around line 284-293):

```typescript
  } else if (sysMsg.subtype === 'warning') {
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({
        notification: true,
        title: 'Warning',
        message: (sysMsg as unknown as { message: string }).message,
      }),
    });
  }
```

Add a `retry` branch immediately after the `warning` branch, before the closing `}`:

```typescript
  } else if (sysMsg.subtype === 'warning') {
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({
        notification: true,
        title: 'Warning',
        message: (sysMsg as unknown as { message: string }).message,
      }),
    });
  } else if (sysMsg.subtype === 'retry') {
    ctx.enqueue({
      type: 'status',
      data: JSON.stringify({
        notification: true,
        title: 'Retrying',
        message: (sysMsg as unknown as { message: string }).message,
      }),
    });
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/retry-event.test.ts`
Expected: PASS (1 test)

- [ ] **Step 5: Commit**

```bash
git add src/lib/agent-client/stream-handlers.ts src/__tests__/unit/retry-event.test.ts
git commit -m "feat(retry): emit retry SSE from systemHandler

Add retry branch to systemHandler that emits a status SSE with
title 'Retrying'. Mirrors the existing warning branch.
Includes unit test for the new branch."
```

---

## Task 2: Client transport — onRetry callback + reset accumulator

**Files:**
- Modify: `src/hooks/useSSEStream/event-handlers.ts:61-100` (SSECallbacks interface) and `:246-259` (status case)
- Modify: `src/hooks/useSSEStream.ts:80-103` (proxy object)
- Test: `src/__tests__/unit/retry-event.test.ts` (append)

- [ ] **Step 1: Append failing test for handleSSEEvent retry status**

Append to `src/__tests__/unit/retry-event.test.ts` (add these imports at the top alongside existing imports, then add the describe block at the bottom):

Add to imports at top of file:
```typescript
import { handleSSEEvent } from '../../hooks/useSSEStream/event-handlers';
import type { SSECallbacks } from '../../hooks/useSSEStream/event-handlers';
```

Append at bottom of file:
```typescript
describe('handleSSEEvent retry status', () => {
  it('calls onRetry and resets accumulated text to empty', () => {
    let retryMessage: string | undefined;
    const callbacks = {
      onRetry: (msg: string) => { retryMessage = msg; },
      onStatus: () => {},
    } as unknown as SSECallbacks;
    const event = {
      type: 'status' as const,
      data: JSON.stringify({ notification: true, title: 'Retrying', message: '重试 (1)' }),
    };
    const result = handleSSEEvent(event, '旧文本', new Map(), callbacks);
    assert.equal(retryMessage, '重试 (1)');
    assert.equal(result, '', 'transport accumulator must reset to empty on retry');
  });

  it('does not call onRetry for non-retry status', () => {
    let called = false;
    const callbacks = {
      onRetry: () => { called = true; },
      onStatus: () => {},
    } as unknown as SSECallbacks;
    const event = {
      type: 'status' as const,
      data: JSON.stringify({ notification: true, title: 'Warning', message: 'be careful' }),
    };
    handleSSEEvent(event, 'acc', new Map(), callbacks);
    assert.equal(called, false);
  });
});
```

- [ ] **Step 2: Run tests to verify the new ones fail**

Run: `npx tsx --test src/__tests__/unit/retry-event.test.ts`
Expected: FAIL — `onRetry` not in `SSECallbacks` (TypeScript error) and `handleSSEEvent` returns `'旧文本'` instead of `''`.

- [ ] **Step 3: Add onRetry to SSECallbacks interface**

In `src/hooks/useSSEStream/event-handlers.ts`, find the `SSECallbacks` interface (line 72, after `onWarning?`):

```typescript
  onWarning?: (message: string) => void;
```

Add immediately after it:

```typescript
  onWarning?: (message: string) => void;
  onRetry?: (message: string) => void;
```

- [ ] **Step 4: Detect retry in status case and return empty string**

In `src/hooks/useSSEStream/event-handlers.ts`, find the status case's notification branch (around line 254-258):

```typescript
          } else {
            if (statusData.title === 'Warning' && statusData.message) {
              callbacks.onWarning?.(statusData.message);
            }
            callbacks.onStatus(statusData.message || statusData.title || undefined);
          }
```

Add retry detection between the warning check and the onStatus call. The retry case returns `''` early to reset the transport accumulator:

```typescript
          } else {
            if (statusData.title === 'Warning' && statusData.message) {
              callbacks.onWarning?.(statusData.message);
            }
            if (statusData.title === 'Retrying' && statusData.message) {
              callbacks.onRetry?.(statusData.message);
              return '';
            }
            callbacks.onStatus(statusData.message || statusData.title || undefined);
          }
```

- [ ] **Step 5: Proxy onRetry through useSSEStream**

In `src/hooks/useSSEStream.ts`, find the proxied callbacks object (around line 90, after `onWarning`):

```typescript
        onWarning: (m) => callbacksRef.current?.onWarning?.(m),
```

Add immediately after it:

```typescript
        onWarning: (m) => callbacksRef.current?.onWarning?.(m),
        onRetry: (m) => callbacksRef.current?.onRetry?.(m),
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx tsx --test src/__tests__/unit/retry-event.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 7: Commit**

```bash
git add src/hooks/useSSEStream/event-handlers.ts src/hooks/useSSEStream.ts src/__tests__/unit/retry-event.test.ts
git commit -m "feat(retry): parse retry SSE and reset transport accumulator

Add onRetry callback to SSECallbacks. Detect title:'Retrying' in
handleSSEEvent status case, call onRetry, and return '' to reset
the transport-layer accumulator so new text starts fresh.
Proxy onRetry through useSSEStream."
```

---

## Task 3: State management — handleRetry + clearRetryBannerIfAny

**Files:**
- Modify: `src/lib/stream-session-manager/stream-blocks.ts:12-29` (ActiveStream interface) and append two functions
- Test: `src/__tests__/unit/retry-event.test.ts` (append)

- [ ] **Step 1: Append failing tests for handleRetry and clearRetryBannerIfAny**

Append to `src/__tests__/unit/retry-event.test.ts`:

Add to imports at top of file:
```typescript
import {
  handleRetry,
  clearRetryBannerIfAny,
} from '../../lib/stream-session-manager/stream-blocks';
import type { ActiveStream } from '../../lib/stream-session-manager/stream-blocks';
```

Append at bottom of file:
```typescript
function makeStream(): ActiveStream {
  return {
    sessionId: 'test-session',
    abortController: new AbortController(),
    snapshot: {
      sessionId: 'test-session',
      phase: 'active' as const,
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
      startedAt: Date.now(),
      completedAt: null,
      error: null,
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
    },
    idleCheckTimer: null,
    lastEventTime: Date.now(),
    gcTimer: null,
    accumulatedText: '',
    accumulatedReasoning: '',
    streamingBlocksArray: [],
    toolUsesArray: [],
    toolResultsArray: [],
    toolOutputAccumulated: '',
    toolTimeoutInfo: null,
    isIdleTimeout: false,
    sendMessageFn: null,
    _emitRafId: null,
    isRetrying: false,
  };
}

describe('handleRetry', () => {
  it('clears accumulated text and text blocks, upserts retry banner', () => {
    const stream = makeStream();
    stream.accumulatedText = '旧文本';
    stream.streamingBlocksArray = [
      { type: 'text', id: 't1', content: '旧文本' },
      { type: 'tool_use', id: 'tu1', toolName: 'bash', toolId: 'tu1', content: '{}' },
    ];

    handleRetry(stream, 'LLM 连接中断，正在重试 (1)');

    assert.equal(stream.accumulatedText, '');
    assert.equal(stream.isRetrying, true);
    const textBlocks = stream.streamingBlocksArray.filter((b) => b.type === 'text');
    assert.equal(textBlocks.length, 0, 'text blocks must be removed');
    const retryBlocks = stream.streamingBlocksArray.filter((b) => b.id === 'retry-test-session');
    assert.equal(retryBlocks.length, 1, 'exactly one retry banner');
    assert.equal(retryBlocks[0].type, 'warning');
    assert.equal(retryBlocks[0].content, 'LLM 连接中断，正在重试 (1)');
    const toolBlocks = stream.streamingBlocksArray.filter((b) => b.type === 'tool_use');
    assert.equal(toolBlocks.length, 1, 'tool_use blocks must be preserved');
  });

  it('updates existing retry banner in-place (no stacking)', () => {
    const stream = makeStream();
    handleRetry(stream, '重试 (1)');
    handleRetry(stream, '重试 (2)');

    const retryBlocks = stream.streamingBlocksArray.filter((b) => b.id === 'retry-test-session');
    assert.equal(retryBlocks.length, 1, 'must not stack multiple banners');
    assert.equal(retryBlocks[0].content, '重试 (2)');
  });
});

describe('clearRetryBannerIfAny', () => {
  it('removes retry banner and resets flag when retrying', () => {
    const stream = makeStream();
    handleRetry(stream, '重试 (1)');
    assert.equal(stream.isRetrying, true);

    clearRetryBannerIfAny(stream);

    assert.equal(stream.isRetrying, false);
    const retryBlocks = stream.streamingBlocksArray.filter((b) => b.id === 'retry-test-session');
    assert.equal(retryBlocks.length, 0);
  });

  it('is a no-op when not retrying', () => {
    const stream = makeStream();
    stream.streamingBlocksArray = [
      { type: 'text', id: 't1', content: 'hello' },
    ];

    clearRetryBannerIfAny(stream);

    assert.equal(stream.isRetrying, false);
    assert.equal(stream.streamingBlocksArray.length, 1, 'must not touch other blocks');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx tsx --test src/__tests__/unit/retry-event.test.ts`
Expected: FAIL — `handleRetry` and `clearRetryBannerIfAny` are not exported (import error). Also `isRetrying` is not on `ActiveStream` (TypeScript error).

- [ ] **Step 3: Add isRetrying to ActiveStream interface**

In `src/lib/stream-session-manager/stream-blocks.ts`, find the `ActiveStream` interface (line 12-29). Add `isRetrying` as the last field before the closing `}`:

```typescript
export interface ActiveStream {
  sessionId: string;
  abortController: AbortController;
  snapshot: SessionStreamSnapshot;
  idleCheckTimer: ReturnType<typeof setInterval> | null;
  lastEventTime: number;
  gcTimer: ReturnType<typeof setTimeout> | null;
  accumulatedText: string;
  accumulatedReasoning: string;
  streamingBlocksArray: StreamingBlock[];
  toolUsesArray: ToolUseInfo[];
  toolResultsArray: ToolResultInfo[];
  toolOutputAccumulated: string;
  toolTimeoutInfo: { toolName: string; elapsedSeconds: number } | null;
  isIdleTimeout: boolean;
  sendMessageFn: ((content: string, files?: FileAttachment[]) => void) | null;
  _emitRafId: number | null;
  isRetrying?: boolean;
}
```

- [ ] **Step 4: Implement handleRetry and clearRetryBannerIfAny**

In `src/lib/stream-session-manager/stream-blocks.ts`, append these two functions after the existing `applyUsage` function (around line 97, after its closing `}`):

```typescript
export function handleRetry(stream: ActiveStream, message: string): void {
  const retryId = `retry-${stream.sessionId}`;
  stream.streamingBlocksArray = [
    ...stream.streamingBlocksArray.filter(
      (b) => b.id !== retryId && b.type !== 'text',
    ),
    { type: 'warning', id: retryId, content: message },
  ];
  stream.accumulatedText = '';
  stream.isRetrying = true;
}

export function clearRetryBannerIfAny(stream: ActiveStream): void {
  if (!stream.isRetrying) return;
  const retryId = `retry-${stream.sessionId}`;
  stream.streamingBlocksArray = stream.streamingBlocksArray.filter(
    (b) => b.id !== retryId,
  );
  stream.isRetrying = false;
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx tsx --test src/__tests__/unit/retry-event.test.ts`
Expected: PASS (7 tests total: 1 systemHandler + 2 handleSSEEvent + 2 handleRetry + 2 clearRetryBannerIfAny)

- [ ] **Step 6: Commit**

```bash
git add src/lib/stream-session-manager/stream-blocks.ts src/__tests__/unit/retry-event.test.ts
git commit -m "feat(retry): add handleRetry and clearRetryBannerIfAny state helpers

handleRetry clears accumulated text + text blocks, upserts a single
warning block with stable id retry-\${sessionId}, sets isRetrying flag.
clearRetryBannerIfAny removes the banner and resets the flag.
Added isRetrying? to ActiveStream interface."
```

---

## Task 4: Wire onRetry and banner clearing into createEventHandlers

**Files:**
- Modify: `src/lib/stream-session-manager/event-handlers.ts:1-16` (imports), `:29-38` (onText), `:135-146` (after onWarning), `:187-192` (onError), `:205-208` (onResult), `:213-216` (onStopped)

- [ ] **Step 1: Update imports**

In `src/lib/stream-session-manager/event-handlers.ts`, find the import block from `./stream-blocks` (lines 4-16):

```typescript
import {
  applyUsage,
  emit,
  updateOrAppendTextBlock,
  updateOrAppendChildTextBlock,
  insertToolUseBlock,
  insertPendingToolUseBlock,
  insertChildToolUseBlock,
  insertChildToolResultBlock,
  insertToolResultBlock,
  markChildTaskDone,
  updateOrCreateCompactBlock,
} from './stream-blocks';
```

Add `handleRetry` and `clearRetryBannerIfAny`:

```typescript
import {
  applyUsage,
  emit,
  updateOrAppendTextBlock,
  updateOrAppendChildTextBlock,
  insertToolUseBlock,
  insertPendingToolUseBlock,
  insertChildToolUseBlock,
  insertChildToolResultBlock,
  insertToolResultBlock,
  markChildTaskDone,
  updateOrCreateCompactBlock,
  handleRetry,
  clearRetryBannerIfAny,
} from './stream-blocks';
```

- [ ] **Step 2: Add onRetry handler (after onWarning)**

Find the `onWarning` handler (lines 135-146):

```typescript
    onWarning: (message) => {
      markActive();
      stream.streamingBlocksArray = [
        ...stream.streamingBlocksArray,
        {
          type: 'warning',
          id: `warning-${Date.now()}`,
          content: message,
        },
      ];
      emit(stream, 'snapshot-updated');
    },
```

Add `onRetry` immediately after the `onWarning` handler's closing `},`:

```typescript
    onRetry: (message) => {
      markActive();
      handleRetry(stream, message);
      emit(stream, 'snapshot-updated');
    },
```

- [ ] **Step 3: Clear banner in onText before updating**

Find the `onText` handler (lines 29-38):

```typescript
    onText: (accumulated, parentToolUseId, taskIndex, taskDescription) => {
      markActive();
      if (parentToolUseId) {
        updateOrAppendChildTextBlock(stream, parentToolUseId, 'text', accumulated, taskIndex, taskDescription);
      } else {
        stream.accumulatedText = accumulated;
        updateOrAppendTextBlock(stream, 'text', accumulated);
      }
      emit(stream, 'snapshot-updated');
    },
```

Add `clearRetryBannerIfAny(stream)` in the `else` branch (main conversation text), before setting `accumulatedText`:

```typescript
    onText: (accumulated, parentToolUseId, taskIndex, taskDescription) => {
      markActive();
      if (parentToolUseId) {
        updateOrAppendChildTextBlock(stream, parentToolUseId, 'text', accumulated, taskIndex, taskDescription);
      } else {
        clearRetryBannerIfAny(stream);
        stream.accumulatedText = accumulated;
        updateOrAppendTextBlock(stream, 'text', accumulated);
      }
      emit(stream, 'snapshot-updated');
    },
```

- [ ] **Step 4: Clear banner in onError**

Find the `onError` handler (lines 187-192):

```typescript
    onError: (acc) => {
      markActive();
      stream.accumulatedText = acc;
      updateOrAppendTextBlock(stream, 'text', acc);
      emit(stream, 'snapshot-updated');
    },
```

Add `clearRetryBannerIfAny(stream)` after `markActive()`:

```typescript
    onError: (acc) => {
      markActive();
      clearRetryBannerIfAny(stream);
      stream.accumulatedText = acc;
      updateOrAppendTextBlock(stream, 'text', acc);
      emit(stream, 'snapshot-updated');
    },
```

- [ ] **Step 5: Clear banner in onResult**

Find the `onResult` handler (lines 205-208):

```typescript
    onResult: (usage) => {
      markActive();
      applyUsage(stream, usage ?? null);
    },
```

Add `clearRetryBannerIfAny(stream)` after `markActive()`:

```typescript
    onResult: (usage) => {
      markActive();
      clearRetryBannerIfAny(stream);
      applyUsage(stream, usage ?? null);
    },
```

- [ ] **Step 6: Clear banner in onStopped**

Find the `onStopped` handler (lines 213-216):

```typescript
    onStopped: () => {
      markActive();
      deps.onStop?.();
    },
```

Add banner clearing with a conditional emit (onStopped has no existing emit, so we only emit if we actually cleared something):

```typescript
    onStopped: () => {
      markActive();
      if (stream.isRetrying) {
        clearRetryBannerIfAny(stream);
        emit(stream, 'snapshot-updated');
      }
      deps.onStop?.();
    },
```

- [ ] **Step 7: Run typecheck to verify wiring is correct**

Run: `npm run typecheck`
Expected: PASS with no errors

- [ ] **Step 8: Run full unit test suite**

Run: `npm run test:unit`
Expected: All tests pass including the 7 retry tests.

- [ ] **Step 9: Commit**

```bash
git add src/lib/stream-session-manager/event-handlers.ts
git commit -m "feat(retry): wire onRetry and banner clearing into stream handlers

Implement onRetry callback calling handleRetry. Add
clearRetryBannerIfAny calls to onText (before text update),
onError, onResult, and onStopped to ensure the retry banner
is removed when streaming resumes or terminates."
```

---

## Task 5: Final verification

- [ ] **Step 1: Run lint**

Run: `npm run lint`
Expected: PASS with no errors

- [ ] **Step 2: Run color lint**

Run: `npm run lint:colors`
Expected: PASS (no new raw colors introduced — existing warning render is unchanged)

- [ ] **Step 3: Run full test suite (typecheck + unit)**

Run: `npm run test`
Expected: PASS

- [ ] **Step 4: Smoke test (manual, requires dev server)**

Start dev server: `npm run dev`

In the chat UI, trigger a retry scenario (e.g., throttle network or temporarily misconfigure provider endpoint mid-stream). Verify:
1. Inline yellow banner appears with "连接中断，正在重试 (N)" message
2. Previously streamed text disappears
3. Retry count increments in-place (no stacking)
4. On successful retry, new text streams from scratch and banner disappears
5. On retry exhaustion, error displays inline and banner disappears

If you cannot trigger a real retry, at minimum verify no regressions by sending a normal message and confirming the full flow still works.

> **Note:** The retry subtype requires SDK 0.6.20+ (currently installed: 0.6.19). The server-side code (Task 1) is harmless with 0.6.19 — the retry branch simply never fires. Full end-to-end verification requires upgrading the SDK.

---

## Self-Review

**Spec coverage:**
- ✅ `systemHandler` retry branch → Task 1
- ✅ SSE transport (onRetry + reset accumulator) → Task 2
- ✅ State management (handleRetry + clearRetryBannerIfAny) → Task 3
- ✅ createEventHandlers wiring (onRetry + all clear points) → Task 4
- ✅ ActiveStream.isRetrying field → Task 3
- ✅ StreamingMessage.tsx — no change needed (existing warning render) ✅
- ✅ Persistence — no change needed (collector only persists title==='Warning') ✅
- ✅ i18n — no change needed (raw SDK message) ✅
- ✅ Testing → Tasks 1-3 include unit tests; Task 5 includes smoke test

**Placeholder scan:** No TBD/TODO. All steps contain complete code.

**Type consistency:**
- `onRetry?: (message: string) => void` — consistent across SSECallbacks (Task 2), proxy (Task 2), and createEventHandlers (Task 4)
- `handleRetry(stream: ActiveStream, message: string)` — consistent in stream-blocks.ts (Task 3) and event-handlers.ts (Task 4)
- `clearRetryBannerIfAny(stream: ActiveStream)` — consistent in stream-blocks.ts (Task 3) and event-handlers.ts (Task 4)
- `isRetrying?: boolean` — consistent in ActiveStream (Task 3) and all handlers (Task 4)
- Retry block id `retry-${stream.sessionId}` — consistent in handleRetry and clearRetryBannerIfAny (both use same formula)
