# Cron 任务不触发问题调查报告

> 调查时间：2026-04-16  
> 调查范围：`electron/cron/*`、`src/components/layout/AppShell.tsx`、`src/lib/cron-tools-sqlite.ts`、`src/app/api/cron/*`

---

## 问题现象

用户设定每天下午 4 点的循环 cron 任务，到点后后台没有实际 fire（前台看不到 AI 回复、没有 Toast 通知）。

---

## 根因分析（共 3 项）

### 1. macOS 窗口关闭后 IPC 事件丢失（最严重）

**问题位置**：`electron/main.ts` + `electron/cron/scheduler.ts`

在 macOS 上点击红色关闭按钮后，应用默认不会退出，但 `mainWindow` 会被置为 `null`。

当 `CronScheduler` tick 到达触发点时，执行：

```ts
mainWindow?.webContents.send('cron:fire', task);
```

由于 `mainWindow` 为 `null`，`cron:fire` IPC 事件**静默丢失**。但 `scheduler.ts` 认为 `onFire` 已成功返回，随后调用 `markFired([task.id], now)` 更新 `last_fired_at`，并将 `nextFireAt` 重新计算到明天。

**结果**：任务被"记账"为已触发，但前端（AppShell）没有收到事件，也就不会执行 prompt。如果用户习惯每天下午 4 点前关闭窗口，任务将永远不会真正执行。

---

### 2. `/api/cron/notify` 端点缺失

**问题位置**：`src/lib/cron-tools-sqlite.ts:71`

AI Agent 通过 `CronCreateToolSqlite` / `CronDeleteToolSqlite` 创建或删除任务后，会调用：

```ts
await fetch(`http://127.0.0.1:${port}/api/cron/notify`, { method: 'POST' });
```

但项目内不存在 `src/app/api/cron/notify/route.ts`（Next.js App Router），导致每次 404。

**影响**：
- 虽然 scheduler 每秒轮询数据库，不会导致任务永久丢失，但任务创建/删除有最多 1 秒延迟。
- 日志里持续出现 404 错误，干扰排查。

---

### 3. 非法 Cron 表达式时静默失败（无任何日志）

**问题位置**：`electron/cron/scheduler.ts:computeNextFireAt()` → `jitteredNextCronRunMs()` → `parseCronExpression()`

`parseCronExpression` 只接受 **5 字段**标准 cron（如 `0 16 * * *`）。如果 LLM 生成了：
- 6 字段（带秒位，如 `0 0 16 * * *`）
- 特殊字符串（如 `@daily`、`@hourly`）
- 非法字符或越界数值

`parseCronExpression` 返回 `null`，`computeNextFireAt` 返回 `Infinity`，任务**永远不会触发，且终端/日志没有任何报错**。

---

## 额外发现：Cron 日期语义偏差

在 `open-agent-sdk-typescript/src/cron/jitter.ts` 的 `computeNextCronRun` 中，day-of-month 和 day-of-week 同时非 `*` 时采用了 **OR** 逻辑：

```ts
const dayMatches = domWild && dowWild ? true : domWild ? dowSet.has(dow) : dowWild ? domSet.has(dom) : domSet.has(dom) || dowSet.has(dow);
```

标准 cron 语义应为 **AND**（两者同时满足才匹配）。虽然大多数日常任务只用一个字段，但这是个潜在 bug，可能导致同时指定日期和星期的任务在不期望的日期触发。

---

## 修复建议

| 优先级 | 问题 | 建议修复方案 |
|--------|------|--------------|
| **P0** | macOS 窗口关闭丢事件 | 方案 A（推荐）：当所有窗口关闭时 `stop()` scheduler，窗口重新 `activate` 时 `start()` scheduler。  <br>方案 B：在 `onFire` 中检测 `mainWindow` 是否存在，不存在则抛出异常；scheduler 捕获异常后**不**调用 `markFired`，任务保留到窗口恢复后再次触发。 |
| **P1** | `/api/cron/notify` 404 | 新建 `src/app/api/cron/notify/route.ts`，返回 `{ ok: true }` 空操作即可（scheduler 靠轮询兜底）。或让工具端移除该调用。 |
| **P2** | 非法 cron 静默失败 | 1) `scheduler.ts` 在 `computeNextFireAt` 返回 `Infinity` 时打印 `console.error`。  <br>2) 在 `cron-tools-sqlite.ts` 和 `src/app/api/cron/route.ts` 的创建入口增加 5 字段 cron 格式预校验。 |
| **P3** | 日期语义偏差 | 若需符合标准 cron，将 `domSet.has(dom) \|\| dowSet.has(dow)` 改为 `domSet.has(dom) && dowSet.has(dow)`。 |

---

## 快速验证

### 验证根因 1（窗口关闭丢事件）

1. 启动应用，创建一个高频测试任务（如 `*/1 * * * *` / 每分钟）。
2. 等待 1 分钟确认能正常触发。
3. **关闭窗口（macOS 红按钮，不要 Cmd+Q）**，再等 1–2 分钟。
4. 查看 `~/.yione/yione.db` 中该任务的 `last_fired_at` 时间戳会更新，但前端没有任何反应。
5. 重新点击 Dock 图标恢复窗口，不会再补发。

### 验证根因 2（notify 404）

在浏览器/终端执行：

```bash
curl -X POST http://localhost:3000/api/cron/notify
```

应返回 404。

### 验证根因 3（非法 cron 静默失败）

在 DevTools Console 执行：

```js
await window.electronAPI.cron.create({
  cron: '@daily',
  prompt: 'test',
  recurring: true,
})
```

任务创建成功，但 scheduler 日志中永远看不到该任务被 check，且无任何错误。

---

## 涉及的关键源码位置

| 文件 | 行号 | 说明 |
|------|------|------|
| `electron/main.ts` | ~766 | `CronScheduler` 初始化，`mainWindow?.webContents.send('cron:fire', task)` |
| `electron/main.ts` | ~1099 | `window-all-closed` 事件处理，未 stop scheduler |
| `electron/cron/scheduler.ts` | 84–147 | `process()` 和 `computeNextFireAt()` |
| `src/lib/cron-tools-sqlite.ts` | 68–77 | `notifyCronChanged()` 调用缺失端点 |
| `src/app/api/cron/route.ts` | 全文件 | 缺少 `notify` 子路由 |
| `open-agent-sdk-typescript/src/cron/jitter.ts` | `computeNextCronRun` | `dayMatches` OR 语义 |
