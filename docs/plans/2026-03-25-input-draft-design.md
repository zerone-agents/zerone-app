# Input Draft 设计文档

## 概述

用户在输入框输入内容但未发送时，切换会话或刷新页面后内容丢失。本功能实现自动保存草稿，进入会话时自动恢复。

## 需求

| 项目 | 决策 |
|------|------|
| 触发时机 | 实时自动保存（输入时防抖） |
| 恢复时机 | 进入会话时自动恢复 |
| 存储策略 | 永久保存到 SQLite |
| 内容范围 | 仅文本内容 |

## 方案

新增独立表 `input_drafts`，session_id 为主键，每个会话一份草稿。

## 数据库 Schema

```sql
CREATE TABLE input_drafts (
  session_id TEXT PRIMARY KEY,
  draft_text TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
);
```

## 数据流

```
保存: MessageInput onChange → debounced(300ms) → PUT /api/draft
恢复: ChatView mount → GET /api/draft → 填充 inputValue
清理: 发送成功 → DELETE /api/draft
```

## 组件改动

### 新增文件
- `src/app/api/draft/route.ts` — API 路由 (GET/PUT/DELETE)
- `src/hooks/useDraft.ts` — 封装草稿操作的 Hook

### 改动文件
- `src/lib/db.ts` — 新增 `input_drafts` 表
- `src/components/chat/MessageInput.tsx` — 接收 `initialDraft` prop，监听变化保存
- `src/components/chat/ChatView.tsx` — 使用 `useDraft` 传递草稿

## 错误处理

| 场景 | 处理 |
|------|------|
| 保存失败 | 静默失败，不打断用户 |
| 加载失败 | 输入框保持空状态 |
| 删除失败 | 不影响后续保存覆盖 |

## 边缘情况

| 场景 | 处理 |
|------|------|
| 空字符串 | 不保存空内容，已有草稿则删除 |
| 切换会话 | 离开时保存当前，进入时加载新的 |
| 发送失败 | 不删除草稿，保留输入 |
| 多窗口并发 | last-write-wins |

## 测试策略

### 单元测试
- `draft-api.test.ts` — API CRUD 逻辑
- `useDraft.test.ts` — Hook 防抖和状态

### E2E 测试
- `draft-flow.spec.ts` — 刷新恢复、发送清除、会话隔离

## 不处理的情况

- 离线场景（不做本地缓存）
- 草稿历史版本（只保留最新）