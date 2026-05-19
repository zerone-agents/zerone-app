# Compact Streaming Design

## Background

open-agent-sdk v0.3.0 新增了完整的 compact 支持：

- `SDKCompactMessage` — 流式事件 `{ type:'compact', phase:'start'|'progress'|'end', text?, summary? }`
- `SDKCompactBoundaryMessage` — 系统消息 `{ type:'system', subtype:'compact_boundary', summary? }`
- `compactConversationStream()` — 流式压缩生成器，在 `QueryEngine.submitMessage()` 内部自动触发

当前客户端 `agent-client.ts` 的消息循环没有处理 `compact` 类型事件，compact 过程对用户完全不可见。

## Goal

捕捉 SDK 的 compact 事件并实现流式输出，在对话流中以内联可折叠 UI 展示压缩过程和摘要。

## Data Flow

```
SDK QueryEngine (auto-compact)
  → yield SDKCompactMessage { type:'compact', phase, text?, summary? }
  → yield SDKCompactBoundaryMessage { type:'system', subtype:'compact_boundary', summary? }
    ↓
agent-client.ts (SSE 格式化)
  → formatSSE({ type:'compact', data: JSON.stringify({phase, text, summary}) })
    ↓
useSSEStream.ts (解析 SSE)
  → callbacks.onCompact({ phase, text, summary })
    ↓
stream-session-manager.ts (状态管理)
  → 更新 streamingBlocksArray 中的 compact block
    ↓
StreamingMessage.tsx (渲染)
  → CompactBlock 组件（可折叠，类似 ToolCallBlock）
```

## Changes

### 1. `src/types/index.ts`

- `SSEEventType` 新增 `'compact'`
- `StreamingBlock.type` 新增 `'compact'`
- `StreamingBlock` 新增可选字段：
  - `compactPhase?: 'start' | 'progress' | 'end'` — 当前阶段
  - `compactSummary?: string` — 压缩完成后摘要

### 2. `src/lib/agent-client.ts`

在 `for await (const message of conversation)` 的 switch 中新增两个 case：

```typescript
case 'compact': {
  const compactMsg = message as SDKCompactMessage;
  controller.enqueue(formatSSE({
    type: 'compact',
    data: JSON.stringify({
      phase: compactMsg.phase,
      text: compactMsg.text,
      summary: compactMsg.summary,
    }),
  }));
  break;
}
```

`compact_boundary` 已在 `system` case 中，需要额外处理 subtype：

```typescript
// 在 system case 的 subtype 分支中添加
else if (sysMsg.subtype === 'compact_boundary') {
  controller.enqueue(formatSSE({
    type: 'compact',
    data: JSON.stringify({
      phase: 'boundary',
      summary: (sysMsg as any).summary,
    }),
  }));
}
```

### 3. `src/hooks/useSSEStream.ts`

- `SSECallbacks` 新增 `onCompact: (data: { phase: string; text?: string; summary?: string }) => void`
- `handleSSEEvent` switch 新增 `'compact'` case
- `consumeSSEStream` 中 dispatch `callbacks.onCompact()`
- `useSSEStream` proxy 新增 `onCompact`

### 4. `src/lib/stream-session-manager.ts`

- `ActiveStream` 新增 `compactAccumulatedText: string`
- 新增 `updateOrCreateCompactBlock(stream, phase, text?, summary?)` 函数：
  - `start`: 创建新的 compact StreamingBlock
  - `progress`: 追加 text 到已有 compact block
  - `end`: 标记完成，保存 summary
  - `boundary`: 可选，标记边界
- `runStream` 中注册 `onCompact` 回调

### 5. `src/components/chat/CompactBlock.tsx` (新建)

类似 `ToolCallBlock` 的可折叠组件：

- 折叠态：显示 `⚡ Compressing context...` 或 `✓ Context compressed`
- 展开态：
  - progress 阶段：实时流式显示压缩文本
  - end 阶段：显示摘要文本
- 使用 `Compress` 图标（`@phosphor-icons/react` → 通过 `@/components/ui/icon`）
- 风格：左侧竖线 + 背景色区分，与 ToolCallBlock 视觉一致

### 6. `src/components/chat/StreamingMessage.tsx`

在 block 渲染 switch 中新增：

```typescript
case 'compact':
  return <CompactBlock key={block.id} ... />;
```

### 7. i18n

`en.ts` / `zh.ts` 新增：
- `compact.title`: "Compressing context" / "正在压缩上下文"
- `compact.completed`: "Context compressed" / "上下文已压缩"
- `compact.summary`: "Summary" / "摘要"

## File List

| File | Change |
|------|--------|
| `src/types/index.ts` | SSEEventType + StreamingBlock 扩展 |
| `src/lib/agent-client.ts` | 捕获 compact + compact_boundary 事件 |
| `src/hooks/useSSEStream.ts` | 新增 onCompact 回调和解析 |
| `src/lib/stream-session-manager.ts` | compact block 状态管理 |
| `src/components/chat/CompactBlock.tsx` | 新建 compact UI 组件 |
| `src/components/chat/StreamingMessage.tsx` | 渲染 compact block |
| `src/i18n/en.ts` | 英文文案 |
| `src/i18n/zh.ts` | 中文文案 |
