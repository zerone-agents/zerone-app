# StreamingMessage 统一渲染设计

> 状态：已批准
> 创建：2026-05-09

## 问题

stream 完成后，`StreamingMessage` 消失，`MessageItem` 接管渲染。两个组件渲染的内容结构几乎相同（text、reasoning、tool_use/tool_result），但组件切换必然导致闪烁。

根因：`useStreamSubscription` 在 completed 事件中同时执行 `appendStreamResult`（追加临时消息到 `messages`）和 `clearSnapshot`（清空快照），导致同一渲染周期内 StreamingMessage 卸载、MessageItem 挂载。

## 设计：StreamingMessage 统一渲染

**核心原则**：StreamingMessage 是最终渲染器，流式完成后不切换到 MessageItem。MessageItem 只负责历史消息。

### 文件改动清单

| 文件 | 改动 |
|------|------|
| **NEW** `src/components/chat/message-actions.tsx` | 提取 CopyButton、RollbackButton、RegenerateButton |
| `src/components/chat/StreamingMessage.tsx` | 增加 completed 状态；`isStreaming=false` 时隐藏 Shimmer/StatusBar，显示操作按钮 |
| `src/components/chat/MessageItem.tsx` | 删除内联的按钮定义，改从 `message-actions.tsx` 导入 |
| `src/components/chat/MessageList.tsx` | StreamingMessage 显示条件改为 `streamingBlocks.length > 0`；空状态判断增加 snapshot 检查 |
| `src/hooks/useStreamSubscription.ts` | completed 时不追加临时消息、不清 snapshot；200ms fetch 只补 `_rowid` 到 snapshot |
| `src/lib/stream-session-manager.ts` | 修复 markBlocksComplete 顺序 bug；snapshot 增加 completedRowid/completedMessageId 字段 |
| `src/types/index.ts` | SessionStreamSnapshot 增加 `completedRowid?: number` 和 `completedMessageId?: string` |
| `src/components/chat/ChatView.tsx` | 处理下次发消息时的 snapshot 清理 + messages 刷新 |

### 关键修复：markBlocksComplete 顺序

当前 `stream-session-manager.ts` 在构建最终 snapshot 之后才调用 `markBlocksComplete`：

```ts
stream.snapshot = { ...buildSnapshot(stream), phase: 'completed', ... };
markBlocksComplete(stream);  // ← 太晚了，snapshot 已构建
stream.streamingBlocksArray = [];
```

导致完成后的 snapshot 中所有 block 的 `isStreaming` 仍为 `true`。当前无影响是因为 StreamingMessage 立即卸载，但统一渲染后 Reasoning 等组件会异常。

修复：将 `markBlocksComplete` 移到 `buildSnapshot` 之前。

### 类型变更

```ts
// SessionStreamSnapshot 新增字段
export interface SessionStreamSnapshot {
  // ... existing fields
  completedRowid?: number;
  completedMessageId?: string;
}
```

### StreamingMessage 新增 props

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

### 状态流转

```
isStreaming=true
  → 显示流式内容 + StreamingStatusBar（Shimmer + 停止按钮）

isStreaming=false（stream 完成）
  → 显示完整内容 + 操作按钮（timestamp/copy/rollback/regenerate）
  → 内容不变（streamingBlocks 已是完整的），只有 UI 装饰切换
  → 移除：Shimmer 动画、StreamingStatusBar、"停止生成"按钮
  → 添加：timestamp、CopyButton、RollbackButton（有 _rowid 时）、RegenerateButton（有 _rowid 时）
```

### useStreamSubscription 改动

completed 事件处理：

1. **不追加临时消息到 `messages`**
2. **不 `clearSnapshot`**（StreamingMessage 继续显示）
3. 200ms 后 fetch → 补充 `completedRowid` / `completedMessageId` 到 snapshot → StreamingMessage 收到新 props 显示 rollback/regenerate
4. 下次用户发消息时：fetch messages（含完成的 assistant 消息）→ setMessages → clearSnapshot → 新 stream 开始

### MessageList 改动

```tsx
// StreamingMessage 显示条件：有 blocks 就显示，不依赖 isStreaming
{(isStreaming || streamingBlocks.length > 0) && (
  <StreamingMessage
    streamingBlocks={streamingBlocks}
    isStreaming={isStreaming}
    // ... streaming props
    // completed props (从 snapshot 读取)
    completedAt={streamSnapshot?.completedAt}
    messageId={streamSnapshot?.completedMessageId}
    rowid={streamSnapshot?.completedRowid}
    canRollback={!!streamSnapshot?.completedRowid}
    canRegenerate={!!streamSnapshot?.completedRowid}
    sessionId={sessionId}
    onRollback={onRollback}
    onRegenerate={onRegenerate}
  />
)}

// 空状态判断增加 snapshot 检查
if (messages.length === 0 && !isStreaming && streamingBlocks.length === 0) {
  // empty state
}
```

### message-actions.tsx 提取

从 MessageItem 中提取以下组件到共享模块：

- `CopyButton` — 复制消息文本
- `RollbackButton` — 回滚到指定消息（含 dry-run 预览）
- `RegenerateButton` — 重新生成

MessageItem 和 StreamingMessage 均从 `message-actions.tsx` 导入。

### 边界情况

- **页面刷新**：snapshot 丢失，messages 从 DB 加载，MessageItem 正常渲染
- **切换 session**：ChatView unmount → 新 session 无 snapshot → MessageItem 处理
- **连续 stream**：旧 snapshot 在下次发消息时清理，不会堆积
- **500 行限制**：StreamingMessage 增加逻辑后注意拆分，操作按钮通过 `message-actions.tsx` 外置

### 收益

- 彻底消除 stream 完成时的闪烁
- 减少一次不必要的 DOM 重建
- 简化 `useStreamSubscription` 的 completed 处理逻辑
- 共享操作按钮组件，减少代码重复
