# Token Usage Indicator — Design

## Summary

Add a circular token usage indicator to the left of the send button in the conversation input area. Shows the latest round's context window usage with real-time updates during streaming and persistence via DB.

## Data Structure

```typescript
interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;      // tracked, not displayed
  cacheCreationTokens: number;  // tracked, not displayed
}
```

## Data Flow

```
SSE result event
  → useSSEStream parses usage from resultData.usage
  → 1) stream-session-manager writes to snapshot.lastUsage (real-time)
  → 2) api/chat/route.ts persists to messages.token_usage column (DB)

Loading a session
  → Read latest assistant message's token_usage from DB
  → Pass to ContextUsageIndicator via MessageInput
```

## Changes

### Types (`src/types/index.ts`)

- Add `TokenUsage` interface
- Add `token_usage?: TokenUsage` to `Message` interface

### SSE Layer (`src/hooks/useSSEStream.ts`)

- Parse `resultData.usage` in the `result` case
- Extract `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`
- New callback `onResult?: (usage?: TokenUsage) => void`

### Stream Manager (`src/lib/stream-session-manager.ts`)

- Add `lastUsage?: TokenUsage` to `SessionStreamSnapshot`
- Wire `onResult` callback to update snapshot

### API Route (`src/app/api/chat/route.ts`)

- Persist `token_usage` to `messages` table when saving assistant message
- Value is `JSON.stringify(tokenUsage)` or `NULL`

### Database (`src/lib/db.ts`)

- Include `token_usage` in message SELECT queries
- Deserialize JSON string to `TokenUsage` object on read

### Hook (`src/hooks/useContextUsage.ts`)

- Accept `snapshot?.lastUsage` and fallback to latest assistant message's `token_usage`
- Return real `used`, `ratio`, `outputTokens` values
- `hasData: true` when data is available

### UI Component (`src/components/chat/ContextUsageIndicator.tsx`)

HoverCard content (simplified):
```
Context window：
7% used (93% left)
19k / 258k tokens used
Yi-One automatically compacts its context
```

Ring color logic (unchanged):
- < 60%: default gray
- 60-80%: warning yellow
- > 80%: error red

### Integration (`src/components/chat/MessageInput.tsx`)

- Place `ContextUsageIndicator` between `PermissionSelectorDropdown` and `FileAwareSubmitButton`
- Pass `messages` and `modelName` props (add to `MessageInputProps`)

### i18n

New keys (replacing old context.* keys):
```typescript
// en.ts
'context.contextWindow': 'Context window',
'context.usageRatio': '{used}% used ({left}% left)',
'context.tokenCount': '{used} / {total} tokens used',
'context.autoCompact': 'Yi-One automatically compacts its context',

// zh.ts
'context.contextWindow': '上下文窗口',
'context.usageRatio': '已使用 {used}%（剩余 {left}%）',
'context.tokenCount': '已使用 {used} / {total} tokens',
'context.autoCompact': 'Yi-One 会自动压缩上下文',
```

Keep existing keys used by `ContextUsageIndicator` (`context.noData`, `context.model`, `context.unknown`).
Remove unused old keys (`context.used`, `context.total`, `context.percentage`, `context.cacheRead`, `context.cacheCreation`, `context.outputTokens`, `context.estimate`).

## Scope

- Latest round token usage only (not cumulative)
- Cache tokens tracked in data layer, not displayed in UI
- Existing `model-context.ts` context window sizes unchanged
