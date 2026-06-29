# SDK 重试事件前端呈现 — 设计稿

- 日期：2026-06-29
- 状态：Draft
- 范围：chat 主路径的流式 UI；仅处理 SDK 新增的 `system / subtype:'retry'` 事件

## 背景

SDK（`@zerone-agent/open-agent-sdk`，待发布的 0.6.20）在网络中断时会自动重试 LLM 调用，并在每次重试时通过流 yield 一个 system event：

```ts
{
  type: 'system',
  subtype: 'retry',
  message: 'LLM 连接中断，正在重试 (1)',  // 计数递增
}
```

重试发生时，**SDK 会丢弃之前累积的 partial text**，重连成功后从头 yield 新的 `partial_message`。前端若不同步清空已渲染文本，新文本会拼到旧文本后面，产生脏数据。

目标：在不破坏现有 `warning` 路径的前提下，把重试状态以最低改动呈现给用户。

## 决策汇总

| 维度 | 决策 | 依据 |
|---|---|---|
| 视觉形式 | 内联 banner，复用现有 `warning` block 渲染 | 与现有 warning 视觉一致，零新增 UI |
| 多次重试 | 单 banner、稳定 id、原地更新计数 | 避免对话区被堆满 |
| 旧 partial text | 静默清空（`accumulatedText` + 现有 `text` block） | SDK 行为如此，前端必须同步 |
| 实现路径 | 复用 `warning` block + 独立 `onRetry` 回调 | 最小改动，语义层独立 |
| 持久化 | 瞬时，不写 SQLite | 重试是流式瞬时事件，重载后无意义 |
| i18n | SDK `message` 原文透传 | 与现有 warning/error 一致；SDK 已本地化 |
| Scope | 仅 chat 主路径、仅 `retry` 子类型 | structured 路径不增量渲染；rate_limit 暂不动 |
| banner 消失时机 | 下一段新 text 到达 / `result` / `error` / `stopped` 任一 | 兜底覆盖所有终态 |

## 数据流

```
SDK: {type:'system', subtype:'retry', message:'…(N)'}
  ↓
agent-client.ts:515  switch → systemHandler(msg, ctx)
  ↓
stream-handlers.ts  systemHandler 新增分支（紧挨现有 warning 分支）:
  ctx.enqueue({ type:'status', data:{ notification:true, title:'Retrying', message } })
  ↓ SSE
useSSEStream/event-handlers.ts  status case 检测 title==='Retrying'
  → callbacks.onRetry?.(message)
  ↓
stream-session-manager/event-handlers.ts  onRetry:
  ① stream.accumulatedText = ''
  ② streamingBlocksArray 过滤掉 type:'text' 的 block
  ③ upsert 单个 {type:'warning', id:`retry-${sessionId}`, content:message}
  ④ stream.isRetrying = true
  ↓ emit('snapshot-updated')
StreamingMessage.tsx  现有 case 'warning' 直接渲染（无需改动）
  ↓ SDK 重连成功，新 partial_message 到达
onText（修改）:
  若 isRetrying → 先移除 retry block、清 flag，再走正常累加
```

**持久化天然成立**：`_stream-collector.ts:145-146` 只在 `title === 'Warning'` 时入库；使用 `'Retrying'` 哨兵自然不入库，无需改 collector。

## 改动清单

| 文件 | 改动 | 估行数 |
|---|---|---|
| `src/lib/agent-client/stream-handlers.ts` | `systemHandler` 加 `else if (subtype === 'retry')` 分支，紧挨 line 284 现有 `warning` 分支。发 `status` SSE，`title:'Retrying'`。 | ~6 |
| `src/hooks/useSSEStream/event-handlers.ts` | ① `SSECallbacks` 接口加 `onRetry?: (message: string) => void`（紧挨 `onWarning?`）；② status case 中 `if (statusData.title === 'Retrying' && statusData.message) callbacks.onRetry?.(statusData.message)` | ~6 |
| `src/hooks/useSSEStream.ts` | callbacks ref 透传 `onRetry`（仿 `onWarning` 的 proxy 方式，line 80-103 区域） | ~3 |
| `src/lib/stream-session-manager/event-handlers.ts` | ① 实现 `onRetry`（4 步，见上）；② 改 `onText`：开头判断 `isRetrying` 则清 banner；③ 抽 `clearRetryBannerIfAny(stream)` helper，在 `onResult`/`onError`/`onStopped` 都调一次兜底 | ~25 |
| `src/lib/stream-session-manager/stream-blocks.ts` | `ActiveStream` 类型加 `isRetrying?: boolean` | ~1 |

**不动的文件**：`StreamingMessage.tsx`（现有 warning case 复用）、`_stream-collector.ts`、`message-parsers.ts`、`final-content.ts`、`types/index.ts`、i18n 文件。

## 关键实现细节

### onRetry 的"原地更新"

用稳定 id（`retry-${sessionId}`），先 filter 掉同 id 再 push：

```ts
const RETRY_ID = `retry-${stream.sessionId}`;
stream.streamingBlocksArray = [
  ...stream.streamingBlocksArray.filter(
    (b) => b.id !== RETRY_ID && b.type !== 'text',
  ),
  { type: 'warning', id: RETRY_ID, content: message },
];
stream.accumulatedText = '';
stream.isRetrying = true;
emit(stream, 'snapshot-updated');
```

### 清空范围

只清 `type:'text'` block。`tool_use` / `reasoning` / `compact` block 保留 —— SDK spec 只声明丢弃 partial text；若后续发现 reasoning 也被丢弃，再扩展范围。

### banner 清除兜底

抽 helper：

```ts
function clearRetryBannerIfAny(stream: ActiveStream): void {
  if (!stream.isRetrying) return;
  const RETRY_ID = `retry-${stream.sessionId}`;
  stream.streamingBlocksArray = stream.streamingBlocksArray.filter(
    (b) => b.id !== RETRY_ID,
  );
  stream.isRetrying = false;
}
```

在 `onText` 开头、`onResult`、`onError`、`onStopped` 都调一次，保证终态时 banner 不残留。

### 哨兵字符串 `'Retrying'`

与现有 `'Warning'` / `'Conversation error'` title 哨兵模式一致，不引入新协议字段。客户端和 collector 都靠 `title ===` 区分。

## 边界情况

| 场景 | 行为 |
|---|---|
| 重试时还没累积任何 text | 清空动作 no-op，banner 照常显示 |
| 重试时已有 tool_use block | 保留（只清 text） |
| 重试耗尽 → `result` error | `onResult`/`onError` 清 banner，错误按现有路径内联显示 |
| 用户点 Stop 中断重试 | `onStopped` 清 banner |
| banner 显示中又来一个 retry | 同 id 覆盖，计数自动更新 |
| `SUPPRESSED_WARNINGS` 名单 | retry message 不在名单内，不会被吞 |

## 测试计划

新增 `src/__tests__/unit/retry-event.test.ts`，使用 `node:test` + `node:assert/strict`，相对路径导入：

1. **systemHandler**：构造 `{subtype:'retry', message:'…(1)'}` system 消息 + mock `StreamContext`（捕获 `enqueue` 调用），断言 enqueue 了 `{type:'status', data: JSON.parse → { title:'Retrying', notification:true, message:'…(1)' }}`。
2. **onRetry handler**：构造 `accumulatedText='旧文本'`、`streamingBlocksArray=[{type:'text', id:'t1', content:'旧文本'}]` 的 ActiveStream，调用 `onRetry('重试 (1)')`，断言：
   - `accumulatedText === ''`
   - text block 被移除
   - 存在 `id === 'retry-<sid>'` 的 warning block，content 为 `'重试 (1)'`
   - `isRetrying === true`
3. **onRetry 后再调 onText**：在上一步基础上调用 `onText('新')`，断言：
   - retry block 被移除
   - `isRetrying === false`
   - 新的 text block 内容为 `'新'`

**人工核验**（smoke）：实际 SDK 重连行为无法在单测里 mock，通过 `npm run test:smoke` 人工断网/限速触发重试，观察 banner 出现 / 计数更新 / 文本清空 / 恢复 / banner 消失的完整流程。

## 风险与未决

- **依赖 SDK 0.6.20 发布**：当前安装的是 0.6.19，`retry` 子类型尚未存在。本设计可以在 SDK 升级前先合入（systemHandler 加分支不会破坏 0.6.19 行为），但实际效果要等 SDK 升级后才能验证。
- **reasoning block 是否也需要清空**：SDK spec 未明确。当前设计只清 text，若实测发现 reasoning 也被丢弃，需要扩展 `onRetry` 的清空范围。
- **rate_limit 子类型仍静默 fall-through**：本设计不处理。`rate_limit` 同样有 retry 语义但走不同字段（`retry_after_ms`），如果未来要一起处理，可以复用 `onRetry` 但需要额外传 `retry_after_ms`。
