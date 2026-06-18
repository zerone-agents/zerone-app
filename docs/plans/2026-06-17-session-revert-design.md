# Session Revert (对话 + 文件回退) Design

## Goal

将 Yi-One 现有的「回退到此处」功能从「仅截断 DB 消息」升级为「对话 + 文件同时回退」，复用 SDK 0.6.5 的 `revertSession` 能力。

回退后用户可在原会话继续对话（`createAgent({ resume })` 加载回退后的 transcript）。

## Background — SDK 0.6.5 提供的能力

| 能力 | 说明 |
|------|------|
| `enableFileRevert` (AgentOptions) | 默认 true；git 可用时 SDK 自动创建 `SnapshotEngine`，每轮 assistant 消息自动挂 `_snapshot` 元数据 |
| `revertSession(sessionId, messageId, opts?)` | 无状态函数：读 transcript.json → 用 `_snapshot` 回退文件 → 截断消息 → 写回。无 git 时仅截断对话 |
| `SDKUserMessage { type: 'user'; uuid }` | engine push user 消息后立即 yield，调用方可拿到 user 消息的 SDK UUID |
| `SDKAssistantMessage.uuid` | assistant 消息的 UUID（本次方案不依赖） |

回退锚点是 **user 消息**（用户点自己的消息「回退到此处」）。`revertSession` 在 anchor 处截断（anchor 排除），删除该 user 消息及其后所有内容。

## Message ID 映射策略

Yi-One DB 用自己的 hex ID，SDK transcript 用 UUID。`revertSession` 需要 transcript 里的 messageId。

**方案：DB messages 表新增 `sdk_message_id` 列，流式时捕获。**

- **user 消息**（回退锚点）：流式中 SDK yield `{ type: 'user', uuid }`，后端在 `case 'user'` 分支用 `currentUserMessageId`（已存在于 `AgentStreamOptions`，route.ts 已传入）定位刚插入的 DB 行，写入 `sdk_message_id`。
- **assistant 消息**：本次不捕获（回退锚点始终是 user 消息，YAGNI）。

回退时直接 `revertSession(session.sdk_session_id, db_message.sdk_message_id, { cwd })`。

## DB Migration

File: `src/lib/db/migrations/steps/messages-columns.ts`

在现有 migration step 中追加（幂等）：

```ts
if (!msgColNames.includes('sdk_message_id')) {
  db.exec("ALTER TABLE messages ADD COLUMN sdk_message_id TEXT");
}
```

无需新建 migration step 文件，复用 `messagesColumns` 即可（已有 `sdk_checkpoint_uuid` 等列的同样模式）。

Type 更新：`src/types/index.ts` 的 `Message` interface 加 `sdk_message_id?: string | null;`。

## Proposed Changes

### 1. 流式捕获 user 消息 SDK UUID

File: `src/lib/agent-client.ts` — `streamChat()`

- 从 options 解构 `currentUserMessageId`（已传入，当前未消费）。
- 在消息循环 `for await (const message of conversation)` 中新增分支：

```ts
case 'user': {
  const userMsg = message as import('@zerone-agent/open-agent-sdk').SDKUserMessage;
  if (currentUserMessageId && userMsg.uuid) {
    try { updateMessageSdkId(currentUserMessageId, userMsg.uuid); }
    catch (e) { console.warn('[agent-client] Failed to persist sdk_message_id', e); }
  }
  break;
}
```

File: `src/lib/db/messages.ts`

- 新增 `updateMessageSdkId(messageId, sdkMessageId)`：

```ts
export function updateMessageSdkId(messageId: string, sdkMessageId: string): void {
  const db = getDb();
  db.prepare('UPDATE messages SET sdk_message_id = ? WHERE id = ?').run(sdkMessageId, messageId);
}
```

### 2. 确保文件回退开启

File: `src/lib/agent-client/resolve-config.ts`

- `enableFileRevert` 默认即为 true，无需显式设置。
- 移除已废弃的 `enableFileCheckpointing` 传参（`agent-client.ts` 中 `agentOptions.enableFileCheckpointing = true`）。该字段是旧 claude-agent-sdk 遗留，open-agent-sdk 不识别。改由 SDK 自动管理 snapshot。
- route.ts 中 `enableFileCheckpointing` 透传可保留（不影响），但不再有意义。

### 3. 回退 API 接入 revertSession

File: `src/app/api/chat/rollback/route.ts`

confirm（非 dryRun）分支改为：

```
1. 读 session（含 sdk_session_id、working_directory）
2. 查 anchor user 消息的 sdk_message_id:
   SELECT sdk_message_id FROM messages WHERE rowid = ?
3. 分支:
   a. 有 sdk_session_id 且有 sdk_message_id:
      - revertSession(sdk_session_id, sdk_message_id, { cwd: working_directory })
        → 文件回退（有 git）+ 对话截断（SDK transcript）
      - catch compaction 错误 → 返回明确提示
   b. 无 sdk_session_id 或无 sdk_message_id（旧消息 / 无 git）:
      → 退化到纯 DB 截断（当前行为）
4. truncateMessagesAfter(sessionId, keepUpToRowid)  ← DB 同步截断
5. 不再清空 sdk_session_id（保留！下次 resume 加载回退后 transcript）
6. 返回 { success, deletedCount, changedFiles, promptToRestore }
```

关键改动：**不再 `UPDATE chat_sessions SET sdk_session_id = ''`**。当前 `truncateMessagesAfter` 会清空它，需要改为不清空（或新增一个不清空版本）。

File: `src/lib/db/messages.ts`

- 修改 `truncateMessagesAfter` 或新增 `truncateMessagesAfterKeepSdk(sessionId, keepUpToRowid)`：截断消息但保留 `sdk_session_id`。

### 4. 删除已废弃的 rewind 端点

File: `src/app/api/chat/rewind/route.ts` — 删除。已被 `/api/chat/rollback` 取代，且其中标注「rewindFiles() is not available」。

### 5. UI 微调（可选）

File: `src/components/chat/message-actions.tsx`

- `RollbackButton` 的 confirm 响应中，若 `changedFiles.length > 0` 可展示「已回退 N 个文件变更」提示。属增强项，非阻塞。

## Rollback Flow（时序）

```
UI: 点回退按钮 (rowid)
  → POST /api/chat/rollback { sessionId, rowid, dryRun: true }
  ← { deletedCount, promptToRestore }              ← 预览不变

UI: 点确认
  → POST /api/chat/rollback { sessionId, rowid }
后端:
  session = getSession(sessionId)
  anchor  = SELECT sdk_message_id FROM messages WHERE rowid = ?
  if (session.sdk_session_id && anchor?.sdk_message_id):
      result = revertSession(session.sdk_session_id, anchor.sdk_message_id, { cwd })
      // SDK: 文件回退 + transcript 截断
  else:
      result = { changedFiles: [] }                 // 旧消息退化
  deleted = truncateMessagesAfterKeepSdk(sessionId, rowid - 1)
  ← { success, deletedCount: deleted, changedFiles: result.changedFiles, promptToRestore }

UI: 删除消息 + prompt 放回输入框（当前行为）
下次发送: createAgent({ resume: sdk_session_id }) 加载回退后 transcript，继续对话
```

## Edge Cases

| 场景 | 处理 |
|------|------|
| **无 git 工作区** | `revertSession` 自动只截断对话，不回退文件。`changedFiles` 为空。UI 可提示「仅回退了对话」 |
| **anchor 在 auto-compaction 区** | `revertSession` 抛错（`detectCompactBoundary`）。后端 catch → 返回 `{ success: false, error: '该消息已被压缩，无法回退' }` |
| **旧消息无 sdk_message_id** | 退化到纯 DB 截断（当前行为），清空 sdk_session_id |
| **回退时 session 正在运行** | 复用现有 session lock（`acquireSessionLock`）。rollback API 应在执行前检查锁，拒绝正在运行的 session 回退 |
| **auto-trigger 消息** | `autoTrigger: true` 的消息不产生可见 user 消息，不会有回退按钮，无需特殊处理 |
| **resume 后首个消息** | `revertSession` 后 sdk_session_id 保留；下次 createAgent resume 加载截断后 transcript，首条 user 消息正常获得新 uuid |

## SDK 依赖

- `@zerone-agent/open-agent-sdk@^0.6.5`（package.json 当前 `^0.5.9`，需 bump）

## Verification

- `npm run typecheck` — SDKUserMessage 类型、Message interface
- `npm run lint`
- `npm run test:unit` — 新增 `rollback` 相关单测（truncateMessagesAfterKeepSdk、sdk_message_id 捕获）
- 手动：
  1. 在 git 工作区对话 → agent 修改文件 → 回退 → 验证文件恢复 + 消息删除
  2. 回退后继续对话 → 验证 resume 正常
  3. 非 git 工作区回退 → 验证仅对话回退
  4. 旧会话（无 sdk_message_id）回退 → 验证退化行为
