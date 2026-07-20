# Cron 定时任务系统 — 架构分析报告

> 基于 `feat/cron-agents` 分支代码分析，日期：2026-04-29

> 更新：2026-07-20。以下“重构目标架构”已获确认，将以服务进程内的持久化调度与执行协调器替换现有的懒初始化、SSE 单通道实现。

---

## 重构目标架构

Cron 继续运行在 Zerone 的本地 Next 服务进程中；不迁入 Electron 主进程。Electron 主进程负责服务进程和应用生命周期，Renderer 通过一条共享 WebSocket 接收 Chat 与 Cron 的实时事件，HTTP 保持任务 CRUD 和全量查询。

```mermaid
flowchart LR
  Renderer["Renderer UI"] -->|"HTTP: CRUD / state refresh"| Server["Next 服务进程"]
  Renderer <-->|"一条 Runtime WebSocket"| Server
  Main["Electron 主进程"] -->|"启动 / 退出服务进程"| Server
  Server --> Runtime["CronRuntime"]
  Runtime --> Scheduler["CronScheduler"]
  Runtime --> Coordinator["CronExecutionCoordinator"]
  Scheduler -->|"到期任务"| Coordinator
  Coordinator <--> DB[("SQLite")]
  Coordinator --> Executor["Headless Executor"]
  Executor -->|"/api/chat"| Server
  Coordinator -->|"cron.* 事件"| Server
```

### 运行规则

- 服务进程启动即初始化 `CronRuntime`，不得依赖访问 Cron 页面或 API。
- `CronScheduler` 只负责计算到期与唤醒；`CronExecutionCoordinator` 独占执行领取、活跃任务管理、取消、状态落库与事件发布。
- 同一任务若已有 `pending` 或 `running` 执行，到期时写入 `skipped` 记录，不并发启动 Agent。
- 电脑休眠期间不执行；唤醒后每项到期任务最多补跑一次，不累计补跑。
- 执行失败、超时、被取消或服务重启中断均不自动重试。
- 应用完全退出时停止领取新任务，取消已运行任务并在 drain 超时后标记 `interrupted`；服务异常重启后，启动恢复也将遗留活跃记录标记为 `interrupted`。
- 任务创建和更新共享严格的 Cron 校验；启动时会禁用历史非法任务并将错误暴露给 UI。

### 实时通信

Runtime WebSocket 在同一物理连接上分主题订阅：Chat 保持 `sessionId` 快照流，Cron 新增 `cron` topic，发送 `cron.task.changed` 与 `cron.execution.changed` 增量事件。客户端订阅、重连或窗口恢复时先通过 HTTP 获取权威快照，再应用 WS 增量，避免断线丢失状态。

### 执行状态

`pending`、`running`、`succeeded`、`failed`、`skipped`、`interrupted`、`timeout`。其中 `skipped` 是同任务已在运行时的正常调度结果，不等同于失败。

---

## 1. 系统总览

Cron 定时任务系统是一个嵌入在 Zerone 桌面客户端中的任务调度引擎，允许 AI Agent 创建、管理和执行定时任务。系统采用 **Next.js 服务端调度 + SQLite 持久化 + SSE 实时通知** 的架构。

### 核心能力

| 能力 | 描述 |
|------|------|
| 任务创建 | 支持 cron 表达式（5 字段）和一次性延迟（delay_seconds） |
| 任务类型 | 循环任务（recurring）和一次性任务（one-shot） |
| Agent 绑定 | 每个任务可绑定特定 Agent（bid/legal/policy/hr/finance/business） |
| 执行记录 | 每次触发创建执行记录（cron_executions），支持去重 |
| 实时通知 | 通过 SSE（Server-Sent Events）推送任务变更和执行状态 |
| 过期清理 | 循环任务超过 7 天自动过期（permanent 任务除外） |
| Jitter 机制 | 通过任务 ID 哈希引入抖动，避免任务同时触发 |

---

## 2. 架构图

```
┌─────────────────────────────────────────────────────────────────────┐
│                        Electron 主进程 (Main)                       │
│                                                                     │
│   ┌─────────────┐     IPC      ┌──────────────────────────────┐    │
│   │  Renderer    │◄───────────►│  cron-storage.ts (legacy)     │    │
│   │  (前端 UI)   │             │  notifyCronChanged() → HTTP   │    │
│   └──────┬───────┘             └──────────────────────────────┘    │
│          │                                                          │
│          │ HTTP API / SSE                                          │
└──────────┼──────────────────────────────────────────────────────────┘
           │
           ▼
┌──────────────────────────────────────────────────────────────────────┐
│                    Next.js 服务层 (Server-side)                       │
│                                                                      │
│  ┌──────────────────── API Routes ──────────────────────┐           │
│  │                                                       │           │
│  │  POST   /api/cron              → 创建任务              │           │
│  │  GET    /api/cron              → 列出所有任务           │           │
│  │  DELETE /api/cron?id=xxx       → 删除任务              │           │
│  │  GET    /api/cron/events       → SSE 事件流            │           │
│  │  POST   /api/cron/notify       → 通知任务变更           │           │
│  │  GET    /api/cron/executions   → 查询执行记录           │           │
│  │  POST   /api/cron/executions   → 手动创建执行           │           │
│  │  GET    /api/cron/executions/[id]  → 获取单个执行       │           │
│  │  PATCH  /api/cron/executions/[id]  → 更新执行状态       │           │
│  │  DELETE /api/cron/executions/[id]  → 删除执行记录       │           │
│  │                                                       │           │
│  └───────────────────────┬───────────────────────────────┘           │
│                          │                                           │
│                          ▼                                           │
│  ┌──────────────── CronService (Singleton) ───────────────┐        │
│  │                                                          │        │
│  │  getCronService() → 全局单例（挂在 globalThis 上）        │        │
│  │                                                          │        │
│  │  ┌────────────────┐   ┌───────────────────────────┐    │        │
│  │  │ CronScheduler  │   │ SqliteCronStorage          │    │        │
│  │  │ (30s 轮询)      │   │ (cron_tasks 表 CRUD)       │    │        │
│  │  │                │   │                             │    │        │
│  │  │ • check()      │   │ • load()                   │    │        │
│  │  │ • process()    │   │ • save()                   │    │        │
│  │  │ • computeNext  │   │ • add()                    │    │        │
│  │  │   FireAt()     │   │ • remove()                 │    │        │
│  │  │                │   │ • markFired()               │    │        │
│  │  └───────┬────────┘   └───────────────────────────┘    │        │
│  │          │                                               │        │
│  │          │ onFire(task)                                  │        │
│  │          ▼                                               │        │
│  │  ┌────────────────────────────────────────────┐         │        │
│  │  │ handleFire(task)                            │         │        │
│  │  │                                              │         │        │
│  │  │  1. computeScheduledFireTime (with jitter)   │         │        │
│  │  │  2. createExecutionIfNotExists (去重)        │         │        │
│  │  │  3. executeHeadless(task, executionId)      │         │        │
│  │  │     ├─ createHiddenSession()                │         │        │
│  │  │     │   POST /api/chat/sessions (hidden)    │         │        │
│  │  │     └─ postMessageStream()                  │         │        │
│  │  │         POST /api/chat (content, autoTrigger)│        │        │
│  │  │  4. SSE broadcast: cron:execution-updated   │         │        │
│  │  └────────────────────────────────────────────┘         │        │
│  │                                                          │        │
│  └──────────────────────────────────────────────────────────┘        │
│                          │                                           │
│                          ▼                                           │
│  ┌──────────── SseEmitter (EventEmitter) ───────────┐              │
│  │                                                    │              │
│  │  broadcast('cron:execution-updated', data)         │              │
│  │  broadcast('cron:tasks-changed', data)             │              │
│  │                                                    │              │
│  │  → SSE stream (GET /api/cron/events)              │              │
│  │  → 前端 cronClient.onFire() / .onChanged()        │              │
│  └────────────────────────────────────────────────────┘              │
│                                                                      │
└──────────────────────────────────────────────────────────────────────┘
           │
           ▼
┌──────────────────────────────────────────────────────────────────────┐
│                      SQLite (better-sqlite3)                         │
│                                                                      │
│  ┌─────────────────────────────────────────────────────────┐        │
│  │  cron_tasks                                              │        │
│  │  ├── id TEXT PRIMARY KEY                                 │        │
│  │  ├── cron TEXT NOT NULL          (5-field cron 表达式)    │        │
│  │  ├── prompt TEXT NOT NULL         (执行提示词)            │        │
│  │  ├── created_at INTEGER NOT NULL                           │        │
│  │  ├── last_fired_at INTEGER       (上次触发时间)           │        │
│  │  ├── recurring INTEGER DEFAULT 1  (是否循环)              │        │
│  │  ├── permanent INTEGER DEFAULT 0  (是否永久)              │        │
│  │  └── agent_id TEXT                (绑定 Agent)            │        │
│  └─────────────────────────────────────────────────────────┘        │
│                                                                      │
│  ┌─────────────────────────────────────────────────────────┐        │
│  │  cron_executions                                         │        │
│  │  ├── id TEXT PRIMARY KEY                                 │        │
│  │  ├── cron_task_id TEXT NOT NULL                           │        │
│  │  ├── session_id TEXT                (hidden session)     │        │
│  │  ├── prompt TEXT                                          │        │
│  │  ├── status TEXT                    (pending/running/     │        │
│  │  │                                    succeeded/failed/   │        │
│  │  │                                    timeout/completed)  │        │
│  │  ├── output TEXT                                          │        │
│  │  ├── error TEXT                                           │        │
│  │  ├── started_at TEXT                                      │        │
│  │  ├── completed_at TEXT                                    │        │
│  │  └── scheduled_fire_time INTEGER    (去重键)             │        │
│  │                                                           │        │
│  │  INDEX: idx_cron_exec_task (cron_task_id)                 │        │
│  │  INDEX: idx_cron_exec_started (started_at DESC)           │        │
│  │  UNIQUE: idx_cron_exec_dedup (cron_task_id,               │        │
│  │          scheduled_fire_time)                              │        │
│  └─────────────────────────────────────────────────────────┘        │
│                                                                      │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. 数据流

### 3.1 任务创建流程

```
Agent (LLM)                    Next.js Server              SQLite
    │                              │                         │
    │  CronCreate tool call        │                         │
    ├─────────────────────────────►│                         │
    │                              │                         │
    │                              │  parseCronExpression()  │
    │                              │  computeNextCronRun()   │
    │                              │                         │
    │                              │  storage.add(task)      │
    │                              ├────────────────────────►│
    │                              │                         │ INSERT INTO cron_tasks
    │                              │◄────────────────────────┤
    │                              │                         │
    │                              │  sseEmitter.broadcast   │
    │                              │  ('cron:tasks-changed') │
    │                              │                         │
    │  ← "Cron task created: xxx"  │                         │
    │                              │                         │
```

### 3.2 任务触发流程

```
CronScheduler (30s 轮询)       CronService             Headless
    │                              │                    Executor
    │  check()                     │                       │
    │  storage.load()              │                       │
    │                              │                       │
    │  process(task):              │                       │
    │  now >= nextFireAt?          │                       │
    │       │                      │                       │
    │       ▼ YES                  │                       │
    │  onFire(task) ──────────────►│                       │
    │                              │                       │
    │                              │ createExecutionIf      │
    │                              │ NotExists()            │
    │                              │ (INSERT OR IGNORE)     │
    │                              │                       │
    │                              │ executeHeadless() ────►│
    │                              │                       │
    │                              │                       │ createHiddenSession()
    │                              │                       │ POST /api/chat/sessions
    │                              │                       │
    │                              │                       │ postMessageStream()
    │                              │                       │ POST /api/chat
    │                              │                       │
    │  scheduler:                  │                       │
    │  if recurring:               │                       │
    │    recompute nextFireAt      │                       │
    │    storage.markFired()       │                       │
    │  else:                       │                       │
    │    storage.remove()          │                       │
    │                              │                       │
```

### 3.3 前端实时更新流程

```
前端 (cronClient)              SSE Events API
    │                              │
    │  new EventSource('/api/      │
    │    cron/events')             │
    ├─────────────────────────────►│ ReadableStream
    │                              │
    │  ◄── event: cron:tasks-     │ (任务创建/删除时)
    │       changed                │
    │                              │
    │  ◄── event: cron:execution- │ (执行状态变更时)
    │       updated                │
    │       { status, executionId }│
    │                              │
    │  刷新 UI                     │
```

---

## 4. 模块职责

### 4.1 核心模块

| 模块 | 文件 | 职责 |
|------|------|------|
| **CronService** | `src/lib/cron/cron-service.ts` | 顶层门面，组合 Storage + Scheduler，提供全局单例 |
| **CronScheduler** | `src/lib/cron/cron-scheduler.ts` | 调度引擎，30s 轮询检查 + fire 任务 |
| **SqliteCronStorage** | `src/lib/cron/cron-storage.ts` | cron_tasks 表 CRUD（新版本，支持 agent_id） |
| **HeadlessExecutor** | `src/lib/cron/headless-executor.ts` | 创建隐藏 Session 并发送 prompt 执行 |
| **SseEmitter** | `src/lib/cron/sse-emitter.ts` | Node.js EventEmitter 封装，广播 SSE 事件 |

### 4.2 辅助模块

| 模块 | 文件 | 职责 |
|------|------|------|
| **cron-parser** | `src/lib/cron-parser.ts` | 5 字段 cron 解析 + nextRun 计算（客户端用） |
| **cron-human** | `src/lib/cron-human.ts` | cron 表达式转人类可读文本 |
| **cron-client** | `src/lib/cron-client.ts` | 前端 API 客户端（fetch + SSE EventSource） |
| **cron-storage (legacy)** | `src/lib/cron-storage.ts` | 旧版 Storage 实现（缺少 agent_id，有 save 不在事务中的 bug） |

### 4.3 SDK 层（@codeany/open-agent-sdk）

| 功能 | 说明 |
|------|------|
| `parseCronExpression` | cron 表达式解析 |
| `computeNextCronRun` | 计算下次运行时间 |
| `jitteredNextCronRunMs` | 带 jitter 的下次运行时间（recurring） |
| `oneShotJitteredNextCronRunMs` | 带 jitter 的下次运行时间（one-shot） |
| `isRecurringTaskAged` | 判断循环任务是否过期 |
| `CronCreate/CronDelete/CronList` | Agent 工具定义 |

---

## 5. 关键设计决策

### 5.1 Jitter 抖动机制

为避免大量任务在同一时刻同时触发，系统使用任务 ID 的前 8 位 hex 作为确定性抖动源：

```
jitterFrac = parseInt(taskId.slice(0, 8), 16) / 0xFFFFFFFF
jitter = min(jitterFrac * 0.1 * interval, 4min)
```

- **循环任务**: 基于两次 cron 间隔的 10%，上限 4 分钟
- **一次性任务**: 对整点分钟的任务提前 0~90 秒触发
- **确定性**: 同一任务 ID 总是产生相同的抖动

### 5.2 执行去重

`cron_executions` 表使用 `(cron_task_id, scheduled_fire_time)` 唯一索引防止重复触发：

```sql
INSERT OR IGNORE INTO cron_executions (...) VALUES (...)
```

`createExecutionIfNotExists()` 在 `handleFire()` 中调用，返回 `undefined` 表示已存在（跳过执行）。

### 5.3 全局单例模式

`CronService` 通过 `globalThis.__zerone_cron_service__` 实现全局单例，避免 Next.js 热重载时创建多个实例。

### 5.4 构造时即启动

`CronService` 构造函数中调用 `recoverStaleExecutions()` 恢复孤儿执行，并立即启动 `CronScheduler`。

---

## 6. 已知问题与架构风险

### 6.1 两套 Storage 实现并存

| 文件 | 版本 | 差异 |
|------|------|------|
| `src/lib/cron-storage.ts` | 旧版 | 缺少 agent_id 列；save() 不在事务中；remove 用 IN 子句 |
| `src/lib/cron/cron-storage.ts` | 新版 | 有 agent_id；save() 在事务中；remove 逐条删除 |

两套代码并存容易造成混乱，且旧版 `notifyCronChanged()` 通过 HTTP POST 通知调度器刷新（已不需要）。

### 6.2 旧版 cron-client 测试已过时

`src/lib/cron-client.ts` 已从 Electron IPC 模式切换为 HTTP fetch + SSE 模式，但对应的测试 `cron-client.test.ts` 仍在 mock `window.electronAPI`，导致全部测试失败。

### 6.3 SDK exports 配置缺失

`@codeany/open-agent-sdk` 的 `package.json` exports 配置不完整，导致直接 import 源码路径时出现 `ERR_PACKAGE_PATH_NOT_EXPORTED` 错误。

### 6.4 better-sqlite3 版本不匹配

Node.js 模块版本不匹配（NODE_MODULE_VERSION 143 vs 137），需要 `npm rebuild` 才能运行涉及数据库的测试。

### 6.5 CronScheduler 可靠性

- **30s 轮询间隔**：最坏情况，任务延迟可达 30 秒
- **无持久化 in-flight 状态**：服务重启后，`inFlight` 和 `nextFireAt` Map 丢失，依赖 `recoverStaleExecutions()` 兜底
- **串行执行**：所有任务在同一轮询周期内串行 `await process()`，一个慢任务会阻塞后续任务

### 6.6 Headless Executor 无结果回写

`executeHeadless()` 在 `postMessageStream()` 后不等待执行完成就返回，执行结果通过 `/api/cron/executions/[id]` PATCH 回写，但如果 stream 静默失败，执行记录可能永远停留在 `running` 状态。

---

## 7. 文件索引

```
src/
├── lib/
│   ├── cron/
│   │   ├── cron-service.ts          ← 顶层服务（单例）
│   │   ├── cron-scheduler.ts        ← 调度引擎
│   │   ├── cron-storage.ts          ← SQLite 存储（新版）
│   │   ├── cron-scheduler-singleton.ts ← 重导出
│   │   ├── headless-executor.ts     ← 隐藏执行
│   │   └── sse-emitter.ts           ← SSE 广播
│   ├── cron-storage.ts              ← SQLite 存储（旧版）
│   ├── cron-parser.ts               ← Cron 解析（客户端）
│   ├── cron-human.ts                ← 可读化（客户端）
│   ├── cron-client.ts               ← HTTP API 客户端
│   └── db.ts                        ← 执行记录 CRUD + migration
├── app/api/cron/
│   ├── route.ts                     ← 任务 CRUD API
│   ├── events/route.ts              ← SSE 事件流
│   ├── notify/route.ts              ← 变更通知
│   └── executions/
│       ├── route.ts                 ← 执行记录列表/创建
│       └── [id]/route.ts            ← 单个执行 CRUD
├── types/index.ts                   ← CronExecution, CreateCronTaskParams
└── __tests__/unit/
    ├── cron-client.test.ts          ← （已过时）
    ├── cron-executions-api.test.ts  ← API 路由测试
    ├── cron-human.test.ts           ← 可读化测试
    └── cron-migration.test.ts       ← Scheduler + Storage + DB 测试
```
