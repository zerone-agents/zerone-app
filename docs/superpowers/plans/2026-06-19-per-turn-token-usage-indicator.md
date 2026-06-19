# Per-Turn Token Usage Indicator — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Update the context-usage indicator after each LLM turn during streaming (not only at stream completion) by plumbing per-turn `SDKAssistantMessage.usage` to the live indicator.

**Architecture:** The SDK emits an `SDKAssistantMessage` once per LLM turn, each carrying `usage`. Today `assistantHandler` discards it; only the terminal `SDKResultMessage.usage` reaches the frontend. We add a new `usage` SSE event emitted from `assistantHandler`, mapped client-side into the app `TokenUsage` shape, and applied to `snapshot.lastUsage` via the same path the `result` event already uses. No DB changes; raw SDK values are forwarded verbatim.

**Tech Stack:** Next.js (App Router), TypeScript, `node:test` + `node:assert/strict` for unit tests.

**Spec:** `docs/superpowers/specs/2026-06-19-per-turn-token-usage-indicator-design.md`

**Repo conventions (from AGENTS.md):**
- Pre-commit hook runs lint-staged → `tsc --noEmit` → `tsx --test`. Run `npm run typecheck` and `npm run lint` manually as you go.
- Single unit test: `npx tsx --test src/__tests__/unit/<file>.test.ts` (safe here — these tests do not touch `better-sqlite3`).
- Import order: `'use client'` → React → third-party → internal components → internal lib/hooks → `import type`.
- **Commit discipline:** Per AGENTS.md, do not commit unless the user explicitly asks. Keep each task's changes staged and ready; commit only when the user approves (or instruct the user to run the listed commit commands).
- No comments in code unless asked.

---

## File Structure

| File | Responsibility | Action |
|------|----------------|--------|
| `src/types/index.ts` | Add `'usage'` to the `SSEEventType` union | Modify (`:555`) |
| `src/hooks/useSSEStream/event-handlers.ts` | Add `onUsage` to `SSECallbacks`; extract `toTokenUsage` mapping helper; add `case 'usage'`; refactor `result` case to use the helper | Modify |
| `src/lib/agent-client/stream-handlers.ts` | Emit `usage` SSE event from `assistantHandler` when `msg.usage` is present | Modify (`:25`) |
| `src/lib/stream-session-manager/stream-blocks.ts` | Add `applyUsage(stream, usage)` snapshot helper (sets `lastUsage` + emits) | Modify |
| `src/lib/stream-session-manager/event-handlers.ts` | Wire `onUsage`; refactor `onResult` to use `applyUsage` | Modify (`:196`) |
| `src/__tests__/unit/usage-mapping.test.ts` | Unit tests for `toTokenUsage` | Create |
| `src/__tests__/unit/assistant-usage-event.test.ts` | Unit tests for `assistantHandler` `usage` emission | Create |
| `src/__tests__/unit/stream-apply-usage.test.ts` | Unit test for `applyUsage` helper | Create |

**Unchanged (explicitly out of scope):** `useContextUsage.ts`, `ContextUsageIndicator.tsx`, `_stream-collector.ts`, `db/messages.ts`, all DB migrations, `messages.token_usage` column.

---

## Task 1: Add `'usage'` SSE event type and `onUsage` callback

**Files:**
- Modify: `src/types/index.ts:555`
- Modify: `src/hooks/useSSEStream/event-handlers.ts:58`

- [ ] **Step 1: Add `'usage'` to `SSEEventType`**

In `src/types/index.ts`, locate the `'result'` line in the `SSEEventType` union (around `:555`) and add `'usage'` directly after it:

```typescript
  | 'result'             // final result with usage stats
  | 'usage'              // per-turn token usage (progressive, from SDKAssistantMessage)
  | 'error'              // error occurred
```

- [ ] **Step 2: Add `onUsage` to `SSECallbacks`**

In `src/hooks/useSSEStream/event-handlers.ts`, locate the `onResult` callback in `SSECallbacks` (`:58`) and add `onUsage` immediately after it:

```typescript
  onResult?: (usage?: TokenUsage) => void;
  onUsage?: (usage: TokenUsage) => void;
```

- [ ] **Step 3: Verify it typechecks**

Run: `npm run typecheck`
Expected: PASS (no errors). `TokenUsage` is already imported at the top of `event-handlers.ts` (`:1`).

---

## Task 2: Extract and test `toTokenUsage` mapping helper

This helper maps the SDK's raw snake_case usage object into the app `TokenUsage` shape, including the `total_input_tokens` fallback. It will be shared by the new `usage` case and the existing `result` case.

**Files:**
- Modify: `src/hooks/useSSEStream/event-handlers.ts`
- Create: `src/__tests__/unit/usage-mapping.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/usage-mapping.test.ts`:

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { toTokenUsage } from '../../hooks/useSSEStream/event-handlers';

describe('toTokenUsage', () => {
  it('uses total_input_tokens when present', () => {
    const usage = toTokenUsage({
      input_tokens: 100,
      output_tokens: 50,
      total_input_tokens: 250,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
    });
    assert.equal(usage.totalInputTokens, 250);
    assert.equal(usage.inputTokens, 100);
    assert.equal(usage.outputTokens, 50);
    assert.equal(usage.cacheReadTokens, 10);
    assert.equal(usage.cacheCreationTokens, 5);
  });

  it('falls back to input + cache_read + cache_creation when total_input_tokens absent', () => {
    const usage = toTokenUsage({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
    });
    assert.equal(usage.totalInputTokens, 115);
  });

  it('defaults missing fields to 0', () => {
    const usage = toTokenUsage({});
    assert.equal(usage.inputTokens, 0);
    assert.equal(usage.outputTokens, 0);
    assert.equal(usage.totalInputTokens, 0);
    assert.equal(usage.cacheReadTokens, 0);
    assert.equal(usage.cacheCreationTokens, 0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/usage-mapping.test.ts`
Expected: FAIL — `toTokenUsage is not a function` (not exported yet).

- [ ] **Step 3: Implement `toTokenUsage`**

In `src/hooks/useSSEStream/event-handlers.ts`, add an exported helper near the top of the file (after the imports, before `SSECallbacks`). Define the raw shape inline:

```typescript
interface RawSdkUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export function toTokenUsage(raw: RawSdkUsage): TokenUsage {
  const totalInput = raw.total_input_tokens
    || ((raw.input_tokens || 0)
      + (raw.cache_read_input_tokens || 0)
      + (raw.cache_creation_input_tokens || 0));
  return {
    inputTokens: raw.input_tokens ?? 0,
    outputTokens: raw.output_tokens ?? 0,
    totalInputTokens: totalInput,
    cacheReadTokens: raw.cache_read_input_tokens ?? 0,
    cacheCreationTokens: raw.cache_creation_input_tokens ?? 0,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/usage-mapping.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS.

---

## Task 3: Add client `case 'usage'` and refactor `result` to use `toTokenUsage`

**Files:**
- Modify: `src/hooks/useSSEStream/event-handlers.ts:200-232`

- [ ] **Step 1: Refactor the `result` case to use `toTokenUsage`**

In `src/hooks/useSSEStream/event-handlers.ts`, the `result` case (`:200`) currently builds `usage` inline. Replace the inline block (the `let usage` + `if (resultData.usage) { ... }`) with a call to `toTokenUsage`. The case should become:

```typescript
    case 'result': {
      try {
        const resultData = JSON.parse(event.data);
        if (isSdkResultError(resultData) && resultData.subtype) {
          const sdkError = resultData.errors?.join('\n') || '';
          const errorText = sdkError || getSdkResultErrorMessage(resultData.subtype, resultData.num_turns);
          const next = accumulated + '\n\n**Error:** ' + errorText;
          callbacks.onError(next);
          callbacks.onStatus(undefined);
          return next;
        }
        let usage: TokenUsage | undefined;
        if (resultData.usage) {
          usage = toTokenUsage(resultData.usage);
        }
        callbacks.onResult?.(usage);
      } catch {
        // skip
      }
      callbacks.onStatus(undefined);
      return accumulated;
    }
```

(This removes the now-duplicated `raw`/`totalInput`/object-literal logic that `toTokenUsage` now owns.)

- [ ] **Step 2: Add the `usage` case**

In the same `switch`, add a new `case 'usage'` (place it immediately after the `result` case):

```typescript
    case 'usage': {
      try {
        const raw = JSON.parse(event.data);
        if (raw && typeof raw === 'object') {
          callbacks.onUsage?.(toTokenUsage(raw));
        }
      } catch {
        // skip malformed usage data
      }
      return accumulated;
    }
```

- [ ] **Step 3: Add a test covering the `usage` case via `handleSSEEvent`**

Append to `src/__tests__/unit/usage-mapping.test.ts` a new `describe` that exercises `handleSSEEvent` directly:

```typescript
import { handleSSEEvent } from '../../hooks/useSSEStream/event-handlers';
import type { SSEEvent, TokenUsage } from '../../types';

describe('handleSSEEvent usage case', () => {
  it('invokes onUsage with mapped TokenUsage', () => {
    const captured: TokenUsage[] = [];
    const event: SSEEvent = {
      type: 'usage',
      data: JSON.stringify({
        input_tokens: 200,
        output_tokens: 80,
        total_input_tokens: 400,
        cache_read_input_tokens: 20,
        cache_creation_input_tokens: 0,
      }),
    };
    handleSSEEvent(event, '', new Map(), {
      onText: () => {},
      onReasoning: () => {},
      onToolUse: () => {},
      onToolResult: () => {},
      onToolOutput: () => {},
      onToolProgress: () => {},
      onCompact: () => {},
      onStatus: () => {},
      onPermissionRequest: () => {},
      onToolTimeout: () => {},
      onModeChanged: () => {},
      onTaskUpdate: () => {},
      onKeepAlive: () => {},
      onError: () => {},
      onUsage: (u) => captured.push(u),
    });
    assert.equal(captured.length, 1);
    assert.equal(captured[0].totalInputTokens, 400);
    assert.equal(captured[0].outputTokens, 80);
  });

  it('ignores malformed usage payload', () => {
    let called = false;
    handleSSEEvent({ type: 'usage', data: 'not-json' }, '', new Map(), {
      onText: () => {}, onReasoning: () => {}, onToolUse: () => {}, onToolResult: () => {},
      onToolOutput: () => {}, onToolProgress: () => {}, onCompact: () => {}, onStatus: () => {},
      onPermissionRequest: () => {}, onToolTimeout: () => {}, onModeChanged: () => {},
      onTaskUpdate: () => {}, onKeepAlive: () => {}, onError: () => {},
      onUsage: () => { called = true; },
    });
    assert.equal(called, false);
  });
});
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx tsx --test src/__tests__/unit/usage-mapping.test.ts`
Expected: PASS (all tests, including the two new ones).

- [ ] **Step 5: Verify typecheck + lint**

Run: `npm run typecheck && npm run lint`
Expected: PASS.

---

## Task 4: Emit `usage` event from `assistantHandler`

`assistantHandler` only runs for top-level assistant messages (subagent turns route through `subagentHandler`'s own inline `assistant` branch at `stream-handlers.ts:141-151`), so emitting here will not double-count subagent usage.

**Files:**
- Modify: `src/lib/agent-client/stream-handlers.ts:25-67`
- Create: `src/__tests__/unit/assistant-usage-event.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/assistant-usage-event.test.ts`:

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { assistantHandler } from '../../lib/agent-client/stream-handlers';
import type { SSEEvent } from '../../types';

function makeCtx() {
  const enqueued: SSEEvent[] = [];
  return {
    ctx: {
      enqueue: (e: SSEEvent) => { enqueued.push(e); },
      sessionId: 's1',
      agentRef: { current: null },
      agentOptions: {} as never,
      providerId: 'p1',
      telegramOpts: {} as never,
    },
    enqueued,
  };
}

describe('assistantHandler usage emission', () => {
  it('emits a usage event when msg.usage is present', () => {
    const { ctx, enqueued } = makeCtx();
    assistantHandler(
      {
        type: 'assistant',
        uuid: 'a1',
        message: { role: 'assistant', content: [] },
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          total_input_tokens: 100,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      } as never,
      ctx as never,
      new Map(),
    );
    const usageEvent = enqueued.find((e) => e.type === 'usage');
    assert.ok(usageEvent, 'expected a usage event to be enqueued');
    const parsed = JSON.parse(usageEvent!.data);
    assert.equal(parsed.input_tokens, 100);
    assert.equal(parsed.total_input_tokens, 100);
  });

  it('does not emit a usage event when msg.usage is absent', () => {
    const { ctx, enqueued } = makeCtx();
    assistantHandler(
      { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [] } } as never,
      ctx as never,
      new Map(),
    );
    assert.equal(enqueued.some((e) => e.type === 'usage'), false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/assistant-usage-event.test.ts`
Expected: FAIL — first test fails (`expected a usage event to be enqueued`).

- [ ] **Step 3: Implement the emission**

In `src/lib/agent-client/stream-handlers.ts`, inside `assistantHandler`, after the `for (const block of msg.message.content)` loop and before the function's closing brace (`:67`), add:

```typescript
  if (msg.usage) {
    ctx.enqueue({
      type: 'usage',
      data: JSON.stringify(msg.usage),
    });
  }
```

The payload is the raw SDK `usage` object (snake_case); mapping to the app `TokenUsage` happens client-side in the `usage` case (Task 3).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/assistant-usage-event.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS.

---

## Task 5: Add `applyUsage` snapshot helper

A shared helper that sets `snapshot.lastUsage` and emits `snapshot-updated`. Both `onResult` and `onUsage` will call it.

**Files:**
- Modify: `src/lib/stream-session-manager/stream-blocks.ts`
- Create: `src/__tests__/unit/stream-apply-usage.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/stream-apply-usage.test.ts`. The `makeStream` factory mirrors the one in `src/__tests__/unit/stream-blocks.test.ts` (it must be complete enough for `buildSnapshot`/`emit` to run without throwing):

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { applyUsage } from '../../lib/stream-session-manager/stream-blocks';
import type { ActiveStream } from '../../lib/stream-session-manager/stream-blocks';

function makeStream(): ActiveStream {
  return {
    sessionId: 'test-session',
    abortController: new AbortController(),
    snapshot: {
      sessionId: 'test-session',
      phase: 'active',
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
  };
}

describe('applyUsage', () => {
  it('sets snapshot.lastUsage and preserves it through emit', () => {
    const stream = makeStream();
    const usage = {
      inputTokens: 1,
      outputTokens: 2,
      totalInputTokens: 3,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    };
    applyUsage(stream, usage);
    assert.deepEqual(stream.snapshot.lastUsage, usage);
  });

  it('accepts null to clear usage', () => {
    const stream = makeStream();
    applyUsage(stream, null);
    assert.equal(stream.snapshot.lastUsage, null);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/stream-apply-usage.test.ts`
Expected: FAIL — `applyUsage is not a function`.

- [ ] **Step 3: Implement `applyUsage`**

In `src/lib/stream-session-manager/stream-blocks.ts`:

1. Add `TokenUsage` to the existing `import type { ... } from '@/types'` block at the top (`:1-9`).
2. Add the helper (place it right after the `buildSnapshot` function, before `emit`):

```typescript
export function applyUsage(stream: ActiveStream, usage: TokenUsage | null): void {
  stream.snapshot = { ...stream.snapshot, lastUsage: usage };
  emit(stream, 'snapshot-updated');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/stream-apply-usage.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS.

---

## Task 6: Wire `onUsage` and refactor `onResult` to use `applyUsage`

**Files:**
- Modify: `src/lib/stream-session-manager/event-handlers.ts:1-14` (imports) and `:196-200` (`onResult`)

- [ ] **Step 1: Import `applyUsage`**

In `src/lib/stream-session-manager/event-handlers.ts`, the import block from `./stream-blocks` (`:4-14`) currently imports block helpers. Add `applyUsage` to it:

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
  updateOrCreateCompactBlock,
} from './stream-blocks';
```

- [ ] **Step 2: Refactor `onResult` and add `onUsage`**

Replace the `onResult` callback (`:196-200`) with refactored `onResult` plus a new `onUsage`. Both delegate to `applyUsage`:

```typescript
    onResult: (usage) => {
      markActive();
      applyUsage(stream, usage ?? null);
    },
    onUsage: (usage) => {
      markActive();
      applyUsage(stream, usage);
    },
```

`emit` is still used elsewhere in this file (e.g. `onText`), so leave the `emit` import in place.

- [ ] **Step 3: Verify typecheck + lint**

Run: `npm run typecheck && npm run lint`
Expected: PASS.

- [ ] **Step 4: Run the full unit suite**

Run: `npm run test:unit`
Expected: PASS (all existing + new tests).

---

## Task 7: Manual / smoke verification

**Files:** none (runtime verification)

- [ ] **Step 1: Start the dev server**

Run: `npm run dev`
Open: `http://localhost:3000`

- [ ] **Step 2: Run a multi-turn tool-use conversation**

Send a prompt that forces several LLM turns with tool calls, e.g.:

> Read package.json, then list the dependencies, then summarize the top 3.

- [ ] **Step 3: Observe the indicator advances per turn**

Watch the circular token-usage indicator to the left of the send button. Expected: the ring advances (grows) after each LLM turn during streaming, not only when the stream completes. It should settle to the final value when the run ends.

- [ ] **Step 4: Confirm end-state unchanged after reload**

After the run completes, reload the page. Expected: the indicator shows the final value (sourced from the persisted `messages.token_usage`), same as before this change.

- [ ] **Step 5: Confirm DB unchanged (optional sanity check)**

If a SQLite inspector is available, inspect the assistant row for the run. Expected: a single `token_usage` JSON value (the final cumulative usage) — no new columns, no per-turn rows.

---

## Self-Review (completed by plan author)

**Spec coverage:**
- New `usage` SSE event type → Task 1 ✓
- `assistantHandler` emits raw `msg.usage` → Task 4 ✓
- Client `case 'usage'` with `toTokenUsage` + fallback → Task 2 + Task 3 ✓
- `onUsage` callback in `SSECallbacks` → Task 1 ✓
- stream-session-manager `onUsage` → shared `applyUsage` → Task 5 + Task 6 ✓
- Subagent turns not forwarded (only `assistantHandler` emits) → Task 4 (no subagent emission) ✓
- DB unchanged / `_stream-collector.ts` default-ignores `usage` → no DB task, noted in File Structure ✓
- After-stream fallback via `extractUsage(messages)` → unchanged, verified in Task 7 Step 4 ✓
- Tests (mapping, assistantHandler, helper) → Tasks 2, 3, 4, 5 ✓

**Placeholder scan:** None — every code step contains complete code.

**Type/name consistency:** `toTokenUsage` (Task 2) used in Task 3; `applyUsage` (Task 5) used in Task 6; `onUsage` (Task 1) wired in Tasks 3 and 6; `RawSdkUsage` only local to the helper. Names match across tasks. `TokenUsage` field names (`inputTokens`, `outputTokens`, `totalInputTokens`, `cacheReadTokens`, `cacheCreationTokens`) match `src/types/index.ts:254-260`.
