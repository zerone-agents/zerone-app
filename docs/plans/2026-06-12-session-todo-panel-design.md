# Session Todo Panel — Design

## 背景

SDK 的 TodoWrite tool inputSchema 只有 `content`/`status`/`priority` 三个字段，但代码中 8 处仍在引用已废弃的 `activeForm` 字段。同时需要一个 UI 组件在 TodoWrite 工具调用后实时展示 Todo List。

## 变更概览

### Part 1: 清理 `activeForm` 残留

移除 6 个文件中的 `activeForm` 引用，让类型定义与 SDK 保持一致：

| 文件 | 变更 |
|------|------|
| `src/lib/agent-client/stream-handlers.ts` | 3 处类型移除 `activeForm`，1 处赋值 `t.activeForm \|\| ''` 移除 |
| `src/lib/agent-client.ts` | Map 泛型参数移除 `activeForm` |
| `src/lib/db/tasks.ts` | 参数类型移除 `activeForm`，INSERT 中 `todo.activeForm \|\| null` 改为 `null` |
| `src/app/api/tasks/route.ts` | 请求体类型移除 `activeForm` |

### Part 2: SessionTodoPanel 组件

**位置**: `ChatFilePanel` 内部，FileTree 下方，可折叠。

**布局**:
```
ChatFilePanel
  ├── ResizeHandle
  └── div.flex-col.h-full
        ├── FileTree            (flex-1)
        └── SessionTodoPanel    (flex-shrink-0, 可折叠)
              ├── Header ("Todos 3/5" + 箭头)
              └── Content (todo 列表, overflow-y-auto, max-height 限制)
```

**组件**: `src/components/chat/SessionTodoPanel.tsx`
- Props: `sessionId: string`
- 数据源: fetch `/api/tasks?session_id=xxx&source=sdk`
- 刷新: 监听 `tasks-updated` CustomEvent
- 折叠: localStorage `yione:todo-panel-collapsed`，默认展开
- 空状态: 无 sdk tasks 时不渲染

**Todo Item 视觉**:

| 状态 | 视觉 |
|------|------|
| pending | 空心圆 ○ + 原色文字 |
| in_progress | 实心圆 ● (脉冲动画) + 加粗文字 |
| completed | 勾选 ✓ + 删除线 + muted 色 |
| cancelled | 删除线 + muted 色 |

不显示 priority。只读，不可交互。

**数据流** (复用现有管线，无需修改后端):
```
AI 调用 TodoWrite
  → stream-handlers.ts 拦截 tool_use
  → tool_result 到达 → SSE task_update
  → syncSdkTasks() 写 SQLite
  → window dispatchEvent('tasks-updated')
  → SessionTodoPanel re-fetch /api/tasks
```

**涉及文件**:

| 文件 | 变更类型 |
|------|----------|
| `src/components/chat/SessionTodoPanel.tsx` | 新增 |
| `src/components/chat/ChatFilePanel.tsx` | 修改 — 引入 SessionTodoPanel，传 sessionId |
| `src/lib/agent-client/stream-handlers.ts` | 修改 — 清理 activeForm |
| `src/lib/agent-client.ts` | 修改 — 清理 activeForm |
| `src/lib/db/tasks.ts` | 修改 — 清理 activeForm |
| `src/app/api/tasks/route.ts` | 修改 — 清理 activeForm |

**i18n**: 新增 `todos.title` 等 key 到 `src/i18n/en.ts` 和 `src/i18n/zh.ts`。
