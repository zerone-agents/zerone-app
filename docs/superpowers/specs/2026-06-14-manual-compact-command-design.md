# Manual Compact Slash Command

**Date:** 2026-06-14
**Status:** Approved

## Problem

The SDK (`@zerone-agent/open-agent-sdk` 0.5.7) exposes `agent.compactStream()` and `agent.compact()` for manually triggering context compaction, but these are never called. Compaction is currently passive only — the app surfaces SDK auto-compact events as UI blocks but has no user-initiated trigger. Users cannot proactively compress context when they notice the conversation getting long.

## Solution

Add a `/compact` built-in slash command to the `/` Skills menu that immediately triggers context compaction via the SDK's `compactStream()` API.

## Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Interaction model | Execute on selection | `/compact` is an action, not a model-interpreted instruction. Matches Claude Code native behavior. |
| Streaming concurrency | Disabled during streaming | Avoid conflicts with an in-progress `agent.query()`. Server-side session lock as secondary guard. |
| Persistence | Same as auto-compact | Persist as `assistant` message with compact content blocks (JSON). Reuses `collectStreamResponse` + `handleCompactEvent`. |
| Implementation approach | Dedicated API route (Approach A) | Clean separation, reuses compact block rendering + collector, follows existing REST route pattern. |

## Architecture

### Data Flow

```
User types / → SkillsPopover shows /compact (injected built-in)
            → User selects /compact
            → insertItem intercepts: detects action='compact'
            → triggerCompact(sessionId)
            → POST /api/chat/compact { sessionId }
            → Server: acquireSessionLock → resolveAgentStreamConfig(resume) → createAgent → compactStream()
            → SSE stream: compact(start/progress/end) events
            → Tee: ├─ Client: real-time CompactBlock rendering (reuses existing UI)
                   └─ collectStreamResponse: persists as assistant message
            → finally: close agent, release lock
            → Client onCompleted: refresh message list
```

### Reuse Points

- **SSE event format:** identical to auto-compact (`{type:'compact', data:{phase,text,summary}}`)
- **Client rendering:** `useSSEStream/event-handlers.ts` `onCompact` callback + `updateOrCreateCompactBlock`
- **Server persistence:** `_stream-collector.ts` `handleCompactEvent` → `persistCollectedContent` → `addMessage`

## Components

### 1. Backend: `src/app/api/chat/compact/route.ts`

**Request:** `POST /api/chat/compact` with `{ sessionId: string }`

**Processing:**

1. Validate session exists via `getSession(sessionId)`
2. Check `session.sdk_session_id` — if empty, return `{ error: 'NO_SDK_SESSION', compacted: false }` (no history to compact)
3. `acquireSessionLock(sessionId)` — prevents conflict with in-progress chat
4. Build `AgentOptions` via `resolveAgentStreamConfig` with `resume: sdkSessionId`
5. `createAgent(agentOptions)`
6. `agent.compactStream()` → iterate `AsyncGenerator<SDKCompactMessage>`
7. For each message, use `compactHandler` (`stream-handlers.ts:162`) to format as SSE
8. Return `ReadableStream<string>` as SSE response
9. Tee: `streamForClient` + `streamForCollect`
10. `collectStreamResponse(streamForCollect, sessionId, {}, onComplete)` persists compact blocks as assistant message

**Cleanup (finally):** `agent.close()`, `releaseSessionLock`, `setSessionRuntimeStatus(sessionId, 'idle')`

**Does NOT reuse `streamChat()`** — compact doesn't need user message, permission handler, question handler, or tool handling. The route builds a simplified stream loop that only processes compact events.

### 2. Frontend: Trigger Function

**New file: `src/lib/compact-trigger.ts`**

```typescript
export async function triggerCompact(sessionId: string): Promise<void>
```

Responsibilities:
1. `fetch('/api/chat/compact', { method: 'POST', body: { sessionId } })`
2. Get `ReadableStream` reader
3. Create a lightweight `ActiveStream` in `getStreamsMap()` (phase `'active'`)
4. `consumeSSEStream(reader, callbacks)` — reuses existing SSE consumer
5. `callbacks.onCompact` → calls `updateOrCreateCompactBlock()` to update compact block in stream snapshot
6. On completion: set phase `'completed'`, `emit(stream, 'completed')`, dispatch `refresh-messages` event so UI reloads from DB

Does NOT reuse `startStream` directly — that function is bound to `/api/chat` and carries message/file params. Instead, it reuses the lower-level primitives: `getStreamsMap`, `updateOrCreateCompactBlock`, `buildSnapshot`, `emit`.

### 3. Frontend: Menu Integration

**Type extension (`src/types/index.ts`):**
```typescript
export interface PopoverItem {
  // ...existing fields
  action?: 'compact';
}
```

**`src/hooks/useSkillsPopover.ts` changes:**

- `fetchSkills()`: inject `/compact` at the head of items array as a `PopoverItem` with `action: 'compact'`
- `insertItem()`: before existing `resolveItemSelection` logic, check `item.action === 'compact'` → call `onCompactTrigger()` callback, close popover, clear input
- New callback parameter: `onCompactTrigger: () => void`

**`src/components/chat/MessageInput.tsx` changes:**
- Pass `onCompactTrigger` to `useSkillsPopover`
- The handler checks `isStreaming` — if streaming, show toast `compact.streamingBlocked`, otherwise call `triggerCompact(sessionId)`

### 4. i18n

| Key | EN | ZH |
|-----|----|----|
| `compact.trigger` | Compress context | 压缩上下文 |
| `compact.triggerDescription` | Manually summarize and compress conversation history | 手动摘要并压缩对话历史 |
| `compact.noHistory` | Nothing to compact yet | 没有可压缩的内容 |
| `compact.streamingBlocked` | Cannot compact while response is streaming | 对话进行中，无法压缩 |

## Edge Cases & Error Handling

| Scenario | Handling |
|----------|----------|
| No `sdk_session_id` (empty session) | API returns `{ error: 'NO_SDK_SESSION' }`, client shows toast `compact.noHistory` |
| Streaming in progress | Client-side guard: toast `compact.streamingBlocked`. Server-side: `acquireSessionLock` fails → HTTP 409 |
| Session lock held by another request | Return HTTP 409 `{ error: 'SESSION_BUSY', code: 'SESSION_BUSY' }` |
| `compactStream()` returns no events (nothing to compact) | SDK returns `{ compacted: false }` equivalent; collector persists nothing; client shows toast |
| Agent creation fails (provider/API error) | Catch in route handler, return HTTP 500 with error message |
| Network failure during stream | Client-side `AbortError` handling, stream snapshot set to error phase |

## Testing Strategy

### Unit Tests (`src/__tests__/unit/`)

1. **`compact-route.test.ts`** — API route logic (mock `createAgent`, `compactStream`, `getSession`, session lock)
   - No sdk_session_id → returns NO_SDK_SESSION
   - Session busy → returns 409
   - Successful compact → SSE stream with correct events
   - Agent close in finally
2. **`message-input-logic.test.ts`** (extend existing) — `insertItem` with `action: 'compact'` calls trigger, not badge creation

### Smoke Tests

- Manual `/compact` trigger shows compact block in real-time
- After completion, message list refreshes showing persisted compact message
- `/compact` disabled during streaming

## Files Changed

| File | Change |
|------|--------|
| `src/app/api/chat/compact/route.ts` | **New** — compact API endpoint |
| `src/lib/compact-trigger.ts` | **New** — client-side trigger function |
| `src/types/index.ts` | Add `action?: 'compact'` to `PopoverItem` |
| `src/hooks/useSkillsPopover.ts` | Inject `/compact`, intercept selection, add `onCompactTrigger` |
| `src/components/chat/MessageInput.tsx` | Pass `onCompactTrigger` handler |
| `src/i18n/en.ts` | Add compact i18n keys |
| `src/i18n/zh.ts` | Add compact i18n keys |
| `src/__tests__/unit/compact-route.test.ts` | **New** — route unit tests |
| `src/__tests__/unit/message-input-interactions.test.ts` | Extend — action command interception |
