# StreamingMessage 统一渲染实施计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** StreamingMessage 在流式完成后不切换到 MessageItem，彻底消除闪烁。

**Architecture:** 提取操作按钮到共享模块，StreamingMessage 增加 completed 状态显示操作按钮，useStreamSubscription 不再追加临时消息和清空 snapshot。

**Tech Stack:** React 19, TypeScript, Tailwind CSS

---

## Task 1: 修复 markBlocksComplete 顺序 bug

**Files:**
- Modify: `src/lib/stream-session-manager.ts:676-692`

**Step 1: 修改 runStream 中的 completed 处理顺序**

在 `runStream` 函数中，将 `markBlocksComplete(stream)` 移到 `buildSnapshot` 之前：

```ts
// 找到这段代码（约 line 676-692）：
stream.snapshot = {
  ...buildSnapshot(stream),
  phase: 'completed',
  ...
};
markBlocksComplete(stream);
stream.streamingBlocksArray = [];

// 改为：
markBlocksComplete(stream);
stream.snapshot = {
  ...buildSnapshot(stream),
  phase: 'completed',
  ...
};
stream.streamingBlocksArray = [];
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/lib/stream-session-manager.ts
git commit -m "fix: markBlocksComplete before buildSnapshot to fix isStreaming flag"
```

---

## Task 2: 扩展 SessionStreamSnapshot 类型

**Files:**
- Modify: `src/types/index.ts:768-789`

**Step 1: 添加 completedRowid 和 completedMessageId 字段**

在 `SessionStreamSnapshot` 接口中添加：

```ts
export interface SessionStreamSnapshot {
  // ... existing fields (keep all)
  completedRowid?: number;
  completedMessageId?: string;
}
```

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "feat: add completedRowid/completedMessageId to SessionStreamSnapshot"
```

---

## Task 3: 提取操作按钮到共享模块

**Files:**
- Create: `src/components/chat/message-actions.tsx`

**Step 1: 创建 message-actions.tsx**

提取 MessageItem 中的 CopyButton、RollbackButton、RegenerateButton：

```tsx
'use client';

import { useState, useCallback } from 'react';
import { Button } from "@/components/ui/button";
import { Copy, Check, Rewind, SpinnerGap, ArrowClockwise } from "@/components/ui/icon";
import { useTranslation } from '@/hooks/useTranslation';
import type { TranslationKey } from '@/i18n';

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  }, [text]);

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-xs text-muted-foreground/60 hover:text-muted-foreground h-auto"
      title="Copy"
    >
      {copied ? (
        <Check size={12} className="text-status-success-foreground" />
      ) : (
        <Copy size={12} />
      )}
    </Button>
  );
}

interface RollbackPreview {
  deletedCount: number;
}

export function RollbackButton({
  sessionId,
  rowid,
  onRollback,
}: {
  sessionId: string;
  rowid: number;
  onRollback: (keepUpToRowid: number, promptToRestore?: string | null) => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'preview' | 'loading' | 'done'>('idle');
  const [preview, setPreview] = useState<RollbackPreview | null>(null);

  const handleDryRun = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch('/api/chat/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, rowid, dryRun: true }),
      });
      const data = await res.json();
      if (data.success) {
        setPreview(data);
        setState('preview');
      } else {
        setState('idle');
      }
    } catch {
      setState('idle');
    }
  }, [sessionId, rowid]);

  const handleRollback = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch('/api/chat/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, rowid }),
      });
      const data = await res.json();
      if (data.success) {
        setState('done');
        onRollback(rowid, data.promptToRestore);
        setTimeout(() => setState('idle'), 3000);
      } else {
        setState('idle');
      }
    } catch {
      setState('idle');
    }
  }, [sessionId, rowid, onRollback]);

  if (state === 'done') {
    return (
      <span className="text-xs text-status-success-foreground">
        {t('messageList.rollbackDone' as TranslationKey)}
      </span>
    );
  }

  if (state === 'preview' && preview) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">
          {t('messageList.rollbackPreview' as TranslationKey, { count: preview.deletedCount })}
        </span>
        <Button
          variant="link"
          size="xs"
          onClick={handleRollback}
          className="text-xs text-primary h-auto p-0"
        >
          {t('messageList.rollbackConfirm' as TranslationKey)}
        </Button>
        <Button
          variant="link"
          size="xs"
          onClick={() => setState('idle')}
          className="text-xs text-muted-foreground h-auto p-0"
        >
          {t('messageList.rollbackCancel' as TranslationKey)}
        </Button>
      </span>
    );
  }

  return (
    <Button
      variant="ghost"
      onClick={handleDryRun}
      disabled={state === 'loading'}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-xs text-muted-foreground/60 hover:text-muted-foreground h-auto"
      title={t('messageList.rollbackToHere' as TranslationKey)}
    >
      {state === 'loading' ? (
        <SpinnerGap size={12} className="animate-spin" />
      ) : (
        <Rewind size={12} />
      )}
    </Button>
  );
}

export function RegenerateButton({ onRegenerate, disabled }: { onRegenerate: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      onClick={onRegenerate}
      disabled={disabled}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-xs text-muted-foreground/60 hover:text-muted-foreground h-auto"
      title={t('messageList.regenerate' as TranslationKey)}
    >
      <ArrowClockwise size={12} />
    </Button>
  );
}
```

**Step 2: 运行 lint 和 typecheck**

Run: `npm run lint && npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/chat/message-actions.tsx
git commit -m "feat: extract CopyButton/RollbackButton/RegenerateButton to message-actions"
```

---

## Task 4: 更新 MessageItem 使用共享按钮

**Files:**
- Modify: `src/components/chat/MessageItem.tsx:31-182`

**Step 1: 导入共享按钮并删除内联定义**

在 MessageItem.tsx 顶部添加导入：

```tsx
import { CopyButton, RollbackButton, RegenerateButton } from './message-actions';
```

删除 `CopyButton` (line 31-58)、`RollbackButton` (line 64-167)、`RegenerateButton` (line 169-182) 的内联定义。

删除 `RollbackPreview` 类型定义 (line 60-62)。

**Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/chat/MessageItem.tsx
git commit -m "refactor: MessageItem use shared message-actions buttons"
```

---

## Task 5: 更新 StreamingMessage 支持 completed 状态

**Files:**
- Modify: `src/components/chat/StreamingMessage.tsx`

**Step 1: 导入共享按钮和工具**

在顶部添加：

```tsx
import { CopyButton, RollbackButton, RegenerateButton } from './message-actions';
import { parseDBDate } from '@/lib/utils';
```

**Step 2: 扩展 StreamingMessageProps**

```tsx
interface StreamingMessageProps {
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  statusText?: string;
  onForceStop?: () => void;
  // completed state
  completedAt?: string;
  messageId?: string;
  canRollback?: boolean;
  canRegenerate?: boolean;
  onRollback?: (rowid: number) => void;
  onRegenerate?: () => void;
  rowid?: number;
  sessionId?: string;
}
```

**Step 3: 更新 StreamingMessage 组件签名**

```tsx
export function StreamingMessage({
  streamingBlocks,
  isStreaming,
  statusText,
  onForceStop,
  completedAt,
  messageId,
  canRollback,
  canRegenerate,
  onRollback,
  onRegenerate,
  rowid,
  sessionId,
}: StreamingMessageProps) {
```

**Step 4: 计算 copy 文本**

在组件内部，计算用于复制的文本：

```tsx
const textForCopy = streamingBlocks
  .filter(b => b.type === 'text')
  .map(b => b.content.trim())
  .join('\n');
```

**Step 5: 计算 timestamp**

```tsx
const timestamp = completedAt
  ? parseDBDate(completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  : undefined;
```

**Step 6: 在 AIMessage 底部添加操作栏**

在 `<AIMessage>` 的 `</MessageContent>` 之后、`</AIMessage>` 之前添加：

```tsx
      {!isStreaming && (
        <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
          {timestamp && <span className="text-xs text-muted-foreground/50">{timestamp}</span>}
          {canRollback && sessionId && rowid && onRollback && (
            <RollbackButton
              sessionId={sessionId}
              rowid={rowid}
              onRollback={onRollback}
            />
          )}
          {canRegenerate && onRegenerate && (
            <RegenerateButton onRegenerate={onRegenerate} />
          )}
          {textForCopy && <CopyButton text={textForCopy} />}
        </div>
      )}
```

需要在外层 `<AIMessage>` 上添加 `className="group"` 以支持 hover 效果。

**Step 7: 运行 lint 和 typecheck**

Run: `npm run lint && npm run typecheck`
Expected: PASS

**Step 8: Commit**

```bash
git add src/components/chat/StreamingMessage.tsx
git commit -m "feat: StreamingMessage support completed state with action buttons"
```

---

## Task 6: 更新 useStreamSubscription 不追加临时消息

**Files:**
- Modify: `src/hooks/useStreamSubscription.ts`

**Step 1: 修改 completed 事件处理（约 line 181-200）**

将原来的 `appendStreamResult` + `clearSnapshot` 改为只 fetch 补 _rowid：

```ts
if (event.type === 'completed') {
  setStreamingSessionId('');
  setPendingApprovalSessionId('');

  const { snapshot } = event;

  if (snapshot.errorCode) {
    const errorContent = buildErrorContent(snapshot, t);
    if (errorContent) {
      handleStreamError(sessionId, errorContent, setMessages, abortController.signal);
    } else {
      setMessages((prev) => [...prev, makeLocalError(sessionId, snapshot.error ?? 'Unknown error')]);
    }
    clearSnapshot(sessionId);
    return;
  }

  // 不追加临时消息，不清 snapshot
  // 200ms 后 fetch 补 _rowid
  setTimeout(() => {
    fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`, { signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (!data?.messages) return;
        const last = data.messages[data.messages.length - 1];
        if (last?.role === 'assistant' && last._rowid) {
          // 通过 setStreamSnapshot 更新 snapshot 的 completedRowid/completedMessageId
          setStreamSnapshot(prev => {
            if (!prev || prev.sessionId !== sessionId) return prev;
            return {
              ...prev,
              completedRowid: last._rowid,
              completedMessageId: last.id,
            };
          });
        }
      })
      .catch(() => {});
  }, 200);
}
```

**Step 2: 删除 appendStreamResult 函数（line 86-130）**

删除 `appendStreamResult` 函数定义，因为不再使用。

**Step 3: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/hooks/useStreamSubscription.ts
git commit -m "refactor: useStreamSubscription not append temp message on completed"
```

---

## Task 7: 更新 MessageList 传递 completed props

**Files:**
- Modify: `src/components/chat/MessageList.tsx`

**Step 1: 扩展 MessageListProps**

添加新 props：

```tsx
interface MessageListProps {
  // ... existing
  streamSnapshot?: SessionStreamSnapshot | null;  // 新增
}
```

需要导入类型：

```tsx
import type { Message, StreamingBlock, SessionStreamSnapshot } from '@/types';
```

**Step 2: 解构新 prop**

```tsx
export function MessageList({
  messages,
  streamingBlocks = [],
  isStreaming,
  statusText,
  onForceStop,
  hasMore,
  loadingMore,
  onLoadMore,
  sessionId,
  onRollback,
  onRegenerate,
  streamSnapshot,  // 新增
}: MessageListProps) {
```

**Step 3: 更新 StreamingMessage 渲染条件**

将原来的：

```tsx
{isStreaming && (
  <StreamingMessage ... />
)}
```

改为：

```tsx
{(isStreaming || streamingBlocks.length > 0) && (
  <StreamingMessage
    streamingBlocks={streamingBlocks}
    isStreaming={isStreaming}
    statusText={statusText}
    onForceStop={onForceStop}
    // completed props
    completedAt={streamSnapshot?.completedAt ? new Date(streamSnapshot.completedAt).toISOString() : undefined}
    messageId={streamSnapshot?.completedMessageId}
    rowid={streamSnapshot?.completedRowid}
    canRollback={!!streamSnapshot?.completedRowid}
    canRegenerate={!!streamSnapshot?.completedRowid}
    sessionId={sessionId}
    onRollback={(rowid) => onRollback(rowid)}
    onRegenerate={onRegenerate}
  />
)}
```

**Step 4: 更新空状态判断**

将：

```tsx
if (messages.length === 0 && !isStreaming) {
```

改为：

```tsx
if (messages.length === 0 && !isStreaming && streamingBlocks.length === 0) {
```

**Step 5: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 6: Commit**

```bash
git add src/components/chat/MessageList.tsx
git commit -m "feat: MessageList pass completed props to StreamingMessage"
```

---

## Task 8: 更新 ChatView 传递 streamSnapshot

**Files:**
- Modify: `src/components/chat/ChatView.tsx`

**Step 1: 传递 streamSnapshot 给 MessageList**

在 `<MessageList>` 组件调用中添加 prop：

```tsx
<MessageList
  messages={messages}
  streamingBlocks={streamingBlocks}
  isStreaming={isStreaming}
  statusText={statusText}
  onForceStop={stopStreaming}
  hasMore={hasMore}
  loadingMore={loadingMore}
  onLoadMore={loadEarlierMessages}
  sessionId={sessionId}
  onRollback={handleRollback}
  onRegenerate={handleRegenerate}
  streamSnapshot={streamSnapshot}  // 新增
/>
```

**Step 2: 在 sendMessage 时清理旧的 snapshot**

修改 `useChatSendMessage` 的 sendMessage 函数，在发送新消息前先清理旧 snapshot：

需要在 `useChatSendMessage` 中添加 `clearSnapshot` 调用，或者在 ChatView 中处理。

最简单的方案是在 `sendMessage` 开始时 fetch messages 并 clear snapshot：

```tsx
const sendMessage = useCallback(
  async (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string) => {
    if (isStreaming) return;

    // 清理旧的 completed snapshot，刷新 messages
    const prevSnapshot = getSnapshot(sessionId);
    if (prevSnapshot && prevSnapshot.phase !== 'active') {
      clearSnapshot(sessionId);
      // fetch messages 确保历史完整
      fetch(`/api/chat/sessions/${sessionId}/messages?limit=50`)
        .then(res => res.ok ? res.json() : null)
        .then(data => {
          if (data?.messages) {
            setMessages(data.messages);
          }
        })
        .catch(() => {});
    }

    // ... rest of sendMessage logic
```

需要在 `useChatSendMessage.ts` 中导入 `getSnapshot` 和 `clearSnapshot`：

```tsx
import {
  startStream,
  getSnapshot,
  clearSnapshot,
} from '@/lib/stream-session-manager';
```

**Step 3: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/components/chat/ChatView.tsx src/hooks/useChatSendMessage.ts
git commit -m "feat: ChatView pass streamSnapshot, clear snapshot on new message"
```

---

## Task 9: 补充 SessionStreamSnapshot 的 completedAt 字段

**Files:**
- Modify: `src/lib/stream-session-manager.ts`

**Step 1: 在 completed snapshot 中设置 completedAt**

在 `runStream` 的 completed 处理中（约 line 677-688），确保 `completedAt` 是 ISO string：

```ts
stream.snapshot = {
  ...buildSnapshot(stream),
  phase: 'completed',
  completedAt: new Date().toISOString(),  // 确保是 ISO string
  // ... rest
};
```

注意：当前 `completedAt` 是 `number`（timestamp），需要改为 ISO string 或者在类型中区分。

查看类型定义：`completedAt: number | null`

方案：保持类型不变，在 MessageList 中转换：

```tsx
completedAt={streamSnapshot?.completedAt ? new Date(streamSnapshot.completedAt).toISOString() : undefined}
```

这样不需要改 stream-session-manager。

**Step 2: 跳过此任务（类型已兼容）**

类型定义 `completedAt: number | null` 已经足够，MessageList 在传递时转换即可。

---

## Task 10: 运行 smoke test 验证

**Files:**
- Test: manual smoke test

**Step 1: 启动 dev server**

Run: `npm run dev`

**Step 2: 手动测试**

1. 打开浏览器 http://localhost:3000
2. 创建新 session
3. 发送一条消息，观察流式渲染
4. 流式完成后，观察：
   - 不应出现闪烁
   - StreamingMessage 应继续显示
   - 应显示 timestamp
   - hover 时应显示 copy 按钮
   - 等待 200ms 后应显示 rollback/regenerate 按钮
5. 发送第二条消息：
   - 旧的 StreamingMessage 应消失
   - 旧的 assistant 消息应由 MessageItem 渲染
   - 新的 StreamingMessage 开始流式

**Step 3: 运行 lint 和 typecheck**

Run: `npm run lint && npm run typecheck`
Expected: PASS

---

## Task 11: 最终 commit 和清理

**Step 1: 删除旧的原计划文档**

```bash
git rm docs/plans/2026-05-09-merge-streaming-messageitem.md
```

**Step 2: Commit 清理**

```bash
git add docs/plans/
git commit -m "chore: remove old plan, keep unified design doc"
```

**Step 3: 运行完整测试**

Run: `npm run test`
Expected: PASS

---

## Summary

改动文件：
- `src/lib/stream-session-manager.ts` — 修复 markBlocksComplete 顺序
- `src/types/index.ts` — 添加 completedRowid/completedMessageId
- `src/components/chat/message-actions.tsx` — 新建，提取共享按钮
- `src/components/chat/MessageItem.tsx` — 使用共享按钮
- `src/components/chat/StreamingMessage.tsx` — 支持 completed 状态
- `src/hooks/useStreamSubscription.ts` — 不追加临时消息
- `src/components/chat/MessageList.tsx` — 传递 completed props
- `src/components/chat/ChatView.tsx` — 传递 streamSnapshot
- `src/hooks/useChatSendMessage.ts` — 发消息时清理 snapshot