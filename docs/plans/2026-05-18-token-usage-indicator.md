# Token Usage Indicator Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a circular token usage indicator to the left of the send button showing the latest round's context window usage, with real-time updates during streaming and DB persistence.

**Architecture:** Parse token usage from SSE `result` events, store in `SessionStreamSnapshot.lastUsage` for real-time display, and persist to `messages.token_usage` DB column. The existing `ContextUsageIndicator` component is reused with an updated HoverCard layout. The `useContextUsage` hook is wired to read real data from snapshot (priority) or DB (fallback).

**Tech Stack:** React hooks, SQLite (better-sqlite3), SSE stream processing, Tailwind CSS, i18n

---

### Task 1: Add TokenUsage type and update Message interface

**Files:**
- Modify: `src/types/index.ts:245-254`
- Modify: `src/types/index.ts:844-865`

**Step 1: Add TokenUsage interface**

In `src/types/index.ts`, add before the `Message` interface (around line 245):

```typescript
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}
```

**Step 2: Add token_usage to Message interface**

Add `token_usage?: TokenUsage | null` to the `Message` interface at line 252:

```typescript
export interface Message {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  created_at: string;
  sdk_checkpoint_uuid?: string | null;
  hidden?: number;
  _rowid?: number;
  token_usage?: TokenUsage | null;
}
```

**Step 3: Add lastUsage to SessionStreamSnapshot**

Add `lastUsage` field to `SessionStreamSnapshot` at line 864:

```typescript
export interface SessionStreamSnapshot {
  // ... existing fields ...
  pendingQuestions: Array<{ questionId: string; question: string; options?: string[]; multiSelect?: boolean }>;
  lastUsage?: TokenUsage | null;
}
```

**Step 4: Commit**

```bash
git add src/types/index.ts
git commit -m "feat: add TokenUsage type and lastUsage to SessionStreamSnapshot"
```

---

### Task 2: Parse token usage from SSE result event

**Files:**
- Modify: `src/hooks/useSSEStream.ts:18-45` (SSECallbacks)
- Modify: `src/hooks/useSSEStream.ts:151-165` (result case)

**Step 1: Add onResult callback to SSECallbacks**

In `src/hooks/useSSEStream.ts`, add to the `SSECallbacks` interface (after line 32):

```typescript
onResult?: (usage?: TokenUsage) => void;
```

Also add the import at the top:

```typescript
import type { SSEEvent, PermissionRequestEvent, TokenUsage } from '@/types';
```

**Step 2: Parse usage data in the result case**

Replace the `result` case in `handleSSEEvent` (lines 151-165) with:

```typescript
case 'result': {
  try {
    const resultData = JSON.parse(event.data);
    if (resultData.is_error && resultData.subtype) {
      const errorText = getSdkResultErrorMessage(resultData.subtype, resultData.num_turns);
      const next = accumulated + '\n\n**Error:** ' + errorText;
      callbacks.onError(next);
      callbacks.onStatus(undefined);
      return next;
    }
    let usage: TokenUsage | undefined;
    if (resultData.usage) {
      usage = {
        inputTokens: resultData.usage.input_tokens ?? 0,
        outputTokens: resultData.usage.output_tokens ?? 0,
        cacheReadTokens: resultData.usage.cache_read_input_tokens ?? 0,
        cacheCreationTokens: resultData.usage.cache_creation_input_tokens ?? 0,
      };
    }
    callbacks.onResult?.(usage);
  } catch {
    // skip
  }
  callbacks.onStatus(undefined);
  return accumulated;
}
```

**Step 3: Add onResult to useSSEStream proxy**

In the `useSSEStream` hook's `proxied` object (around line 354), add:

```typescript
onResult: (u) => callbacksRef.current?.onResult?.(u),
```

**Step 4: Commit**

```bash
git add src/hooks/useSSEStream.ts
git commit -m "feat: parse token usage from SSE result event"
```

---

### Task 3: Wire onResult into stream-session-manager

**Files:**
- Modify: `src/lib/stream-session-manager.ts:110-131` (buildSnapshot)
- Modify: `src/lib/stream-session-manager.ts:608-622` (consumeSSEStream callbacks)

**Step 1: Add lastUsage to buildSnapshot**

In `buildSnapshot` function (line 110), add after `pendingQuestions`:

```typescript
lastUsage: stream.snapshot.lastUsage,
```

**Step 2: Add onResult callback to consumeSSEStream call**

In the `consumeSSEStream` callbacks (after `onSkillsUpdated`, around line 621), add:

```typescript
onResult: (usage) => {
  markActive();
  stream.snapshot = { ...stream.snapshot, lastUsage: usage ?? null };
  emit(stream, 'snapshot-updated');
},
```

**Step 3: Commit**

```bash
git add src/lib/stream-session-manager.ts
git commit -m "feat: wire token usage into stream session snapshot"
```

---

### Task 4: Persist token_usage to DB on message save

**Files:**
- Modify: `src/lib/db.ts:1286-1302` (addMessage)
- Modify: `src/lib/db.ts:1255-1284` (getMessages)

**Step 1: Add token_usage parameter to addMessage**

Update `addMessage` function signature and INSERT:

```typescript
export function addMessage(
  sessionId: string,
  role: 'user' | 'assistant' | 'error',
  content: string,
  tokenUsage?: TokenUsage | null,
): Message {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const tokenUsageJson = tokenUsage ? JSON.stringify(tokenUsage) : null;

  db.prepare(
    'INSERT INTO messages (id, session_id, role, content, created_at, token_usage) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, sessionId, role, content, now, tokenUsageJson);

  updateSessionTimestamp(sessionId);

  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Message;
}
```

Add import at top if needed:
```typescript
import type { TokenUsage } from '@/types';
```

**Step 2: Deserialize token_usage in getMessages**

After the `rows.reverse()` line (1282), add deserialization:

```typescript
for (const row of rows) {
  if ((row as Record<string, unknown>).token_usage && typeof (row as Record<string, unknown>).token_usage === 'string') {
    try {
      (row as Record<string, unknown>).token_usage = JSON.parse((row as Record<string, unknown>).token_usage as string);
    } catch {
      (row as Record<string, unknown>).token_usage = null;
    }
  }
}
```

**Step 3: Commit**

```bash
git add src/lib/db.ts
git commit -m "feat: persist and deserialize token_usage in messages DB"
```

---

### Task 5: Persist token_usage in API route

**Files:**
- Modify: `src/app/api/chat/route.ts:539-545` (collectStreamResponse save)
- Modify: `src/app/api/chat/route.ts:482-500` (result event parsing)

**Step 1: Track usage in the SSE result event handler**

In `collectStreamResponse`'s `result` event handler (around line 482), extract and store usage:

Add a variable at the top of the function (near other state variables):
```typescript
let tokenUsage: TokenUsage | undefined;
```

In the `result` event handler, after the `session_id` handling, add:
```typescript
if (resultData.usage) {
  tokenUsage = {
    inputTokens: resultData.usage.input_tokens ?? 0,
    outputTokens: resultData.usage.output_tokens ?? 0,
    cacheReadTokens: resultData.usage.cache_read_input_tokens ?? 0,
    cacheCreationTokens: resultData.usage.cache_creation_input_tokens ?? 0,
  };
}
```

Add import:
```typescript
import type { TokenUsage } from '@/types';
```

**Step 2: Pass tokenUsage to addMessage**

Replace the `addMessage` calls (lines 541 and 567) with:
```typescript
addMessage(sessionId, 'assistant', content, tokenUsage);
```

**Step 3: Commit**

```bash
git add src/app/api/chat/route.ts
git commit -m "feat: persist token_usage when saving assistant messages"
```

---

### Task 6: Wire useContextUsage hook to real data

**Files:**
- Modify: `src/hooks/useContextUsage.ts`

**Step 1: Rewrite useContextUsage to use real data**

Replace the entire file:

```typescript
import { useMemo } from 'react';
import { getContextWindow } from '@/lib/model-context';
import type { Message, TokenUsage, SessionStreamSnapshot } from '@/types';

export interface ContextUsageData {
  modelName: string;
  contextWindow: number | null;
  used: number;
  ratio: number;
  outputTokens: number;
  hasData: boolean;
}

function extractUsage(messages: Message[]): TokenUsage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && messages[i].token_usage) {
      return messages[i].token_usage;
    }
  }
  return null;
}

export function useContextUsage(
  messages: Message[],
  modelName: string,
  snapshot?: SessionStreamSnapshot | null,
): ContextUsageData {
  return useMemo(() => {
    const contextWindow = getContextWindow(modelName);
    const usage = snapshot?.lastUsage ?? extractUsage(messages);

    if (!usage) {
      return {
        modelName,
        contextWindow,
        used: 0,
        ratio: 0,
        outputTokens: 0,
        hasData: false,
      };
    }

    const used = usage.inputTokens + usage.outputTokens;
    const ratio = contextWindow ? Math.min(used / contextWindow, 1) : 0;

    return {
      modelName,
      contextWindow,
      used,
      ratio,
      outputTokens: usage.outputTokens,
      hasData: true,
    };
  }, [messages, modelName, snapshot?.lastUsage]);
}
```

**Step 2: Commit**

```bash
git add src/hooks/useContextUsage.ts
git commit -m "feat: wire useContextUsage to real token data from snapshot/DB"
```

---

### Task 7: Update ContextUsageIndicator UI

**Files:**
- Modify: `src/components/chat/ContextUsageIndicator.tsx`

**Step 1: Update component props and HoverCard content**

The component receives `snapshot` as an optional third prop. Update the interface:

```typescript
interface ContextUsageIndicatorProps {
  messages: Message[];
  modelName: string;
  snapshot?: SessionStreamSnapshot | null;
}
```

Update the function signature:
```typescript
export function ContextUsageIndicator({ messages, modelName, snapshot }: ContextUsageIndicatorProps) {
  const { t } = useTranslation();
  const usage = useContextUsage(messages, modelName, snapshot);
```

Replace the HoverCardContent (the `<HoverCardContent>` block, lines 74-117) with:

```tsx
<HoverCardContent side="top" align="center" className="w-56 p-3 text-xs">
  {!usage.hasData ? (
    <p className="text-muted-foreground">{t('context.noData')}</p>
  ) : (
    <div className="space-y-1.5">
      <p className="font-medium">{t('context.contextWindow')}</p>
      <div className="flex justify-between">
        <span>{t('context.usageRatio', { used: Math.round(usage.ratio * 100), left: Math.round((1 - usage.ratio) * 100) })}</span>
      </div>
      <div className="flex justify-between">
        <span>{t('context.tokenCount', { used: formatTokens(usage.used), total: usage.contextWindow ? formatTokens(usage.contextWindow) : t('context.unknown') })}</span>
      </div>
      <p className="text-[10px] text-muted-foreground pt-1 border-t border-border">
        {t('context.autoCompact')}
      </p>
    </div>
  )}
</HoverCardContent>
```

Also update the import to include `SessionStreamSnapshot`:
```typescript
import type { Message, SessionStreamSnapshot } from '@/types';
```

**Step 2: Commit**

```bash
git add src/components/chat/ContextUsageIndicator.tsx
git commit -m "feat: update ContextUsageIndicator with simplified HoverCard"
```

---

### Task 8: Update i18n keys

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Step 1: Update en.ts**

Replace the existing context.* keys (lines 624-633) with:

```typescript
'context.model': 'Model',
'context.contextWindow': 'Context window',
'context.usageRatio': '{used}% used ({left}% left)',
'context.tokenCount': '{used} / {total} tokens used',
'context.autoCompact': 'Yi-One automatically compacts its context',
'context.noData': 'No context usage data yet',
'context.unknown': 'Unknown',
```

**Step 2: Update zh.ts**

Replace the existing context.* keys (lines 620-629) with:

```typescript
'context.model': '模型',
'context.contextWindow': '上下文窗口',
'context.usageRatio': '已使用 {used}%（剩余 {left}%）',
'context.tokenCount': '已使用 {used} / {total} tokens',
'context.autoCompact': 'Yi-One 会自动压缩上下文',
'context.noData': '暂无上下文统计',
'context.unknown': '未知上下文窗口',
```

**Step 3: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat: update i18n keys for token usage indicator"
```

---

### Task 9: Integrate ContextUsageIndicator into MessageInput

**Files:**
- Modify: `src/components/chat/MessageInput.tsx:37-77` (props)
- Modify: `src/components/chat/MessageInput.tsx:79-106` (destructured props)
- Modify: `src/components/chat/MessageInput.tsx:510-525` (placement)
- Modify: `src/components/chat/ChatView.tsx:377-404` (pass props)

**Step 1: Add props to MessageInputProps**

Add to the interface (around line 76):

```typescript
messages?: Message[];
streamSnapshot?: SessionStreamSnapshot | null;
```

Add the imports:
```typescript
import type { Message, SessionStreamSnapshot } from '@/types';
```

**Step 2: Destructure new props**

Add to the destructured props (around line 105):
```typescript
messages,
streamSnapshot,
```

**Step 3: Place ContextUsageIndicator before submit button**

Import the component:
```typescript
import { ContextUsageIndicator } from './ContextUsageIndicator';
```

Insert between `PermissionSelectorDropdown` and `FileAwareSubmitButton` (around line 517):

```tsx
{modelName && messages && (
  <ContextUsageIndicator
    messages={messages}
    modelName={modelName}
    snapshot={streamSnapshot}
  />
)}
<FileAwareSubmitButton
  status={chatStatus}
  onStop={onStop}
  disabled={disabled}
  inputValue={inputValue}
  hasBadge={!!cliBadge}
/>
```

**Step 4: Pass props from ChatView**

In `ChatView.tsx`, update the `<MessageInput>` call (around line 377) to include:

```tsx
messages={messages}
streamSnapshot={streamSnapshot}
```

**Step 5: Commit**

```bash
git add src/components/chat/MessageInput.tsx src/components/chat/ChatView.tsx
git commit -m "feat: integrate token usage indicator into message input"
```

---

### Task 10: Run typecheck and lint

**Step 1: Run typecheck**

```bash
npm run typecheck
```

Expected: No errors.

**Step 2: Run lint**

```bash
npm run lint
```

Expected: No errors.

**Step 3: Run tests**

```bash
npm run test:unit
```

Expected: All existing tests pass.

**Step 4: Run lint:colors if ContextUsageIndicator changed colors**

```bash
npm run lint:colors
```

Expected: No errors.
