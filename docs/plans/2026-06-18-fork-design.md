# Fork Feature Design

## Overview

Add a "Fork" button to assistant messages that creates a new conversation copied from the current point, preserving all history up to and including the forked message.

## Behavior

- **Button location**: Assistant message action bar, between Copy and Like/Dislike
- **Action**: Creates a new conversation with full history up to the forked assistant message
- **After fork**: Auto-navigate to the new conversation
- **New conversation**: Inherits model, working_directory, provider, agent_id, permission_profile, system_prompt; title = `{original} (Fork)`

## SDK Integration

SDK provides `forkSession(source, newSessionId?, options?)`:
- `ForkSource { sessionId, messageId? }` — fork point
- `ForkOptions { preserveIds?: boolean }` — keep original message IDs
- With `preserveIds: true`: message IDs are NOT regenerated, DB messages keep their `sdk_message_id` as-is
- `_snapshot` is always stripped (fork does not support file revert)

## Data Flow

```
Fork button (assistant message)
  → POST /api/chat/fork { sessionId, rowid }
  → Load session, get sdk_session_id
  → Get assistant message's sdk_message_id by rowid
  → IF sdk_session_id && sdk_message_id:
      forkSession({ sessionId, messageId }, undefined, { preserveIds: true })
      → newSdkSessionId
  → ELSE:
      DB-only fork (newSdkSessionId = '')
  → createSession(inherit config, title + " (Fork)", sdk_session_id = newSdkSessionId)
  → copyMessagesToSession(oldSessionId, newSessionId, upToRowid)
  → return { newSessionId }
  → router.push('/chat/{newSessionId}')
```

## Prerequisite: Capture Assistant SDK UUID

Currently only user messages capture `sdk_message_id`. Assistant messages need it too.

**Approach**: Emit `assistant_uuid` SSE event from `agent-client.ts`, capture in `_stream-collector.ts`, write after `addMessage`.

## Boundary Handling

| Condition | Behavior |
|---|---|
| `sdk_session_id` + `sdk_message_id` both present | Full SDK fork with `preserveIds: true` |
| Either missing | DB-only fork (empty `sdk_session_id`, history injected via `conversationHistory` on first message) |
| Streaming in progress | Fork button disabled |

## Changes

| # | File | Change |
|---|---|---|
| 1 | `src/lib/agent-client.ts` | Emit `assistant_uuid` SSE in `case 'assistant'` |
| 2 | `src/app/api/chat/_stream-collector.ts` | Capture `assistant_uuid`, write `sdk_message_id` after `addMessage` |
| 3 | `src/lib/db/messages.ts` | Add `copyMessagesToSession(from, to, upToRowid)` |
| 4 | `src/app/api/chat/fork/route.ts` | New: fork API route |
| 5 | `src/components/chat/message-actions.tsx` | Add `ForkButton` component |
| 6 | `src/components/chat/StreamingMessage.tsx` | Insert `ForkButton` between Copy and Feedback |
| 7 | `src/i18n/en.ts` + `zh.ts` | Fork i18n keys |

## Non-goals

- No file revert on forked conversations (SDK strips `_snapshot`)
- No fork-from-user-message (only assistant messages get the button)
- No fork history/lineage tracking in UI
