# Per-Turn Token Usage Indicator

**Date:** 2026-06-19
**Status:** Approved (design)
**Topic:** Update the context-usage indicator during streaming, once per LLM turn, instead of only after the stream completes.

## Problem

The circular token-usage indicator next to the send button (`ContextUsageIndicator`) only updates when the agent run finishes. During a multi-turn agentic loop the user sees no progress on context-window fill until the final `result` event arrives.

The data needed to update it earlier already exists: the SDK emits an `SDKAssistantMessage` once per LLM turn, each carrying its own `usage`. But `assistantHandler` currently processes only the message's `content` blocks and **discards `msg.usage`**. Only the terminal `SDKResultMessage.usage` (cumulative) ever reaches the frontend.

So this is a "data exists but is not plumbed through" problem, not a "wait for done" limitation.

## Goal

Surface per-turn `SDKAssistantMessage.usage` to the live indicator so the circle updates after each LLM turn during streaming.

## Non-Goals

- **No DB changes.** The `messages.token_usage` column stays a single final value per assistant message row. Per-turn usage is a live-only signal.
- **No client-side accumulation.** Forward raw SDK values verbatim. A prior turn's `output_tokens` becomes the next turn's input, so `total_input_tokens` already reflects real occupancy; no summing needed.
- **No subagent (Task tool) usage.** Subagent per-turn usage stays internal and does not bubble to the top-level indicator (avoids double counting).
- **No persistence of intermediate usage.** `_stream-collector.ts` (the DB tee path) ignores the new event.

## Current Data Flow (for reference)

```
SDK query()
  └─ SDKResultMessage (terminal, cumulative usage)
       └─ agent-client.ts resultHandler → SSE {type:'result'}
            └─ stream-session-manager onResult → snapshot.lastUsage = usage
                 └─ useContextUsage → ContextUsageIndicator  (updates ONCE, at end)
```

Persistence: `chat/route.ts` tees the stream; `collectStreamResponse` saves **one** assistant message at the end with the final cumulative usage.

## Proposed Data Flow

```
SDK query()
  └─ SDKAssistantMessage (per turn, msg.usage present)
       └─ agent-client.ts case 'assistant' → assistantHandler()
            └─ [NEW] construct TokenUsage → enqueue {type:'usage'}
                 └─ SSE stream ──tee──┐
                                   ├─ collectStreamResponse: switch default → ignored (DB unchanged)
                                   └─ stream-session-manager handleSSEEvent
                                        └─ [NEW] case 'usage' → onUsage(usage)
                                             └─ snapshot.lastUsage = usage
                                                  └─ useContextUsage (unchanged) → indicator updates per turn
```

The terminal `result` event still fires at the end and overwrites `snapshot.lastUsage` with the cumulative value, then `useContextUsage`'s existing fallback (`extractUsage(messages)`, the persisted final usage) takes over after the snapshot clears. End-state behavior is unchanged.

## Design Choice: New `usage` SSE Event

A new `usage` SSE event type carries per-turn usage, distinct from the terminal `result` event.

Rejected alternatives:
- **Reuse `result` per turn** — `result` is the terminal event and its client handler also clears status / handles errors; overloading it is confusing and risky.
- **Pack into the existing `assistant_uuid` event** — `assistant_uuid` currently carries a plain-string UUID; coupling usage semantics to it is hacky.

The `usage` type also mirrors the SDK provider layer's own `StreamChunk.type === 'usage'`, keeping vocabulary consistent.

## Change List

1. **`src/types/index.ts`** — add `'usage'` to `SSEEventType` (near the `'result'` entry, `index.ts:555`).

2. **`src/lib/agent-client/stream-handlers.ts`** (`assistantHandler`, `:25`) — when `msg.usage` is present, forward it **verbatim (raw SDK snake_case)** and `ctx.enqueue({ type: 'usage', data: JSON.stringify(msg.usage) })`. This mirrors how `resultHandler` forwards raw `msg.usage` inside the result payload, keeping mapping on the client side. Only top-level assistant messages reach `assistantHandler` (subagents route through `subagentHandler`'s own inline branch), so no double counting.

   The `usage` event payload is the raw SDK `TokenUsage` object with flat snake_case keys (`input_tokens`, `output_tokens`, `total_input_tokens?`, `cache_read_input_tokens?`, `cache_creation_input_tokens?`).

3. **`src/hooks/useSSEStream/event-handlers.ts`** — add `case 'usage'`: parse the payload, build a `TokenUsage`, and call a new `SSECallbacks.onUsage?.(usage)` callback. Field mapping and the `total_input_tokens` fallback (`input_tokens + cache_read_input_tokens + cache_creation_input_tokens` when `total_input_tokens` is absent) must match the existing `result` case (`:214-217`).

4. **`src/lib/stream-session-manager/event-handlers.ts`** — wire `onUsage` to the same logic as `onResult` (`:196-200`): set `snapshot.lastUsage = usage` and `emit(stream, 'snapshot-updated')`. Extract a small shared helper (e.g. `applyUsage(stream, usage)`) so `onResult` and `onUsage` do not duplicate the snapshot/emit block.

Add `onUsage?: (usage: TokenUsage) => void` to `SSECallbacks` (in `useSSEStream/event-handlers.ts`).

**Unchanged:** `useContextUsage.ts`, `ContextUsageIndicator.tsx`, `_stream-collector.ts`, all DB code (`db/messages.ts`, migrations), `messages.token_usage`.

## Boundary Handling

- **`msg.usage` absent** — skip emitting the `usage` event (no partial/zero values).
- **`total_input_tokens` absent** — compute `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` as the fallback, identical to the `result` case.
- **Subagent (Task tool) turns** — not forwarded; they flow through `subagentHandler`, which never emits `usage`. Top-level indicator reflects only top-level turns.
- **`usage` reaches the DB tee path** — `_stream-collector.ts`'s `processSSELine` switch has no `usage` case, so it hits `default` and is ignored. DB stays a single final value per message.
- **After stream ends** — `useContextUsage`'s existing fallback `extractUsage(messages)` reads the persisted final usage, so the indicator keeps showing the terminal value once the snapshot clears. No regression.

## Testing

- **Unit — `handleSSEEvent` (`useSSEStream/event-handlers.ts`):** feed SSE events with `type: 'usage'` and assert `onUsage` receives a correctly mapped `TokenUsage`, including the `total_input_tokens` fallback path.
- **Unit — `assistantHandler` (`stream-handlers.ts`):** assert it enqueues a `usage` event when `msg.usage` is present and emits nothing when absent.
- **Unit — shared `applyUsage` helper:** assert it sets `snapshot.lastUsage` and emits `snapshot-updated` (covers both `onResult` and `onUsage` wiring).
- **Manual / smoke:** run a multi-turn tool-use conversation in dev and confirm the indicator circle advances after each LLM turn, then settles to the final value at completion.

## Files Touched

- `src/types/index.ts`
- `src/lib/agent-client/stream-handlers.ts`
- `src/hooks/useSSEStream/event-handlers.ts`
- `src/lib/stream-session-manager/event-handlers.ts`
- New unit test(s) under `src/__tests__/unit/`
