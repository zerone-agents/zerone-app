# 合并 StreamingMessage 与 MessageItem

> 状态：待实施
> 创建：2026-05-09

## 问题

stream 完成后，`StreamingMessage` 消失，`MessageItem` 接管渲染。两个组件渲染的内容结构几乎相同（text、reasoning、tool_use/tool_result），但组件切换必然导致闪烁。

当前渲染流程：
```
stream 完成
  → clearSnapshot → streamSnapshot = null → isStreaming = false
  → StreamingMessage 消失
  → appendStreamResult → messages 追加 assistant 消息 → MessageItem 渲染
  → 两个组件切换 → 闪烁
```

## 方案

**合并两个组件**：让 StreamingMessage 同时支持流式和完成两种状态。stream 完成后不切换组件，StreamingMessage 自身过渡到完成状态。

### 涉及文件

| 文件 | 改动 |
|------|------|
| `src/components/chat/StreamingMessage.tsx` | 增加完成状态：隐藏 status bar/停止按钮，显示 timestamp、copy、rollback、regenerate 按钮 |
| `src/components/chat/MessageList.tsx` | StreamingMessage 不再仅依赖 `isStreaming`，流式刚完成时也继续显示；不再追加临时消息 |
| `src/hooks/useStreamSubscription.ts` | `appendStreamResult` 不追加临时消息，只做 200ms fetch 补 `_rowid` |

### StreamingMessage 新增 props

```tsx
interface StreamingMessageProps {
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  statusText?: string;
  onForceStop?: () => void;
  // 新增：完成状态
  completedAt?: string;           // timestamp 显示
  messageId?: string;             // 用于 copy
  canRollback?: boolean;          // rollback 按钮
  canRegenerate?: boolean;        // regenerate 按钮
  onRollback?: (rowid: number) => void;
  onRegenerate?: () => void;
  rowid?: number;                 // rollback 需要
  sessionId?: string;             // rollback 需要
}
```

### 状态过渡逻辑

```
isStreaming=true  → 显示流式内容 + StreamingStatusBar（状态栏/停止按钮）
isStreaming=false → 显示完整内容 + 操作按钮（copy/timestamp/rollback/regenerate）
```

`isStreaming` 从 true 变为 false 时，内容不变（streamingBlocks 已经是完整的），只是 UI 装饰元素切换：
- 移除：Shimmer 动画、StreamingStatusBar、"停止生成"按钮
- 添加：timestamp、CopyButton、RollbackButton（有 _rowid 时）、RegenerateButton（有 _rowid 时）

### useStreamSubscription 改动

stream completed 后：
1. 不追加临时消息到 `messages`
2. 不 `clearSnapshot`（StreamingMessage 继续显示）
3. 200ms 后 fetch → 补充 `_rowid` 到 snapshot 或通过回调更新 StreamingMessage
4. 下次用户发消息或切换 session 时才 `clearSnapshot`

### MessageList 改动

```tsx
{/* StreamingMessage 在有 streamingBlocks 时显示（不论 isStreaming） */}
{(isStreaming || streamingBlocks.length > 0) && (
  <StreamingMessage
    streamingBlocks={streamingBlocks}
    isStreaming={isStreaming}
    ...
    messageId={...}
    canRollback={...}
    canRegenerate={...}
  />
)}
```

### 收益

- 彻底消除 stream 完成时的闪烁
- 减少一次不必要的 DOM 重建
- 简化 `useStreamSubscription` 的 completed 处理逻辑
