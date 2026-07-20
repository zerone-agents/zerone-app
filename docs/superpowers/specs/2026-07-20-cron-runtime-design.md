# Cron Runtime 重构设计

**日期：** 2026-07-20  
**状态：** 已确认，待实施

## 目标

修复现有 Cron 的懒初始化、同任务可能重入、退出时无受控停止、历史非法表达式无可见错误，以及独立 SSE 通道带来的实时传输分裂问题。

本设计不迁移 Cron 到 Electron 主进程。Cron 调度与 headless Agent 执行继续在本地 Next 服务进程中运行，Electron 主进程只负责服务进程生命周期。

## 决策

- 服务启动即初始化 Cron runtime；不依赖 UI 或 API 访问。
- 同一任务最多一个活跃执行。若触发时已有 `pending` 或 `running` 执行，新增一条 `skipped` 执行记录。
- 休眠期间不运行；唤醒后对每个到期任务最多补跑一次。
- 完全退出或服务重启中断的执行记录为 `interrupted`；不自动重试。
- 执行失败仅记录 `failed`；不自动重试。
- HTTP 保留 CRUD、列表与历史查询；Cron 实时事件迁移到与 Chat 共用的一条 Runtime WebSocket。

## 架构

```mermaid
flowchart TB
  subgraph Renderer
    UI["Cron UI"]
    Client["Runtime WebSocket Client"]
  end
  subgraph Service["Next 服务进程"]
    API["Cron HTTP API"]
    Runtime["CronRuntime"]
    Scheduler["CronScheduler"]
    Coordinator["CronExecutionCoordinator"]
    Executor["Headless Executor"]
    WSS["Runtime WebSocket Server"]
  end
  DB[("SQLite")]
  UI --> API
  Client <-->|"topic: cron"| WSS
  API --> Runtime
  Runtime --> Scheduler
  Scheduler --> Coordinator
  Coordinator <--> DB
  Coordinator --> Executor
  Coordinator --> WSS
```

### 模块职责

| 模块 | 职责 |
|---|---|
| `CronRuntime` | 启动/停止 scheduler、恢复中断记录、连接 coordinator。 |
| `CronScheduler` | 计算下一次执行、处理休眠后的单次补跑、通知 coordinator；不直接运行 Agent。 |
| `CronExecutionCoordinator` | 原子领取执行、活跃任务索引、跳过规则、状态流转、取消及 WS 发布。 |
| `Headless Executor` | 接收 `AbortSignal`，创建 hidden session 并执行任务。 |
| Cron HTTP API | 任务 CRUD、日志查询、手动执行；返回服务端计算的 `nextRunAt`。 |
| Runtime WebSocket | 在共享连接中提供 `cron` topic 的增量事件。 |

## 状态与数据

执行状态为 `pending`、`running`、`succeeded`、`failed`、`skipped`、`interrupted`、`timeout`。

`cron_executions` 增加或规范化以下事实：状态、计划触发时间、跳过原因、开始/结束时间与错误。对 `(cron_task_id, scheduled_fire_time)` 保持唯一约束以消除重复领取。领取任务、检查既有活跃执行和创建 execution 必须由同一 SQLite 事务完成。

任务数据增加可选的校验错误字段，或使用等价的可查询持久化错误记录。服务启动扫描历史任务；无效 cron 任务被禁用并返回明确错误。创建与更新必须共用验证器。

## 调度与执行流程

1. 服务进程启动时执行 `CronRuntime.start()`，恢复所有遗留的 `pending/running` 为 `interrupted`，扫描并禁用非法任务，再启动 scheduler。
2. scheduler 发现到期任务时调用 coordinator。
3. coordinator 在 SQLite 事务内检查该 task 是否有活跃 execution：有则写入 `skipped` 并发事件；无则创建 `pending`。
4. coordinator 登记运行句柄，更新为 `running`，将 `AbortSignal` 传给 executor。
5. executor 结束后，coordinator 写入终态、解除运行句柄并推送 `cron.execution.changed`。
6. scheduler 按任务规则计算下一次执行。休眠唤醒只处理当前已到期的一次，不补偿多个历史周期。

手动执行同样经 coordinator 领取，遵循同一不重入规则。

## 退出与恢复

完全退出时，runtime 停止 scheduler，拒绝新的领取请求，为每个活跃 execution 发出 abort。等待有限 drain 窗口；未自然完成的 execution 写 `interrupted` 后关闭服务。异常退出不保证 drain；下一次启动恢复步骤负责标记遗留活跃记录。两种情形都不自动重试。

## 实时通信

将现有 chat 专用 WebSocket 客户端/服务端泛化为 Runtime WebSocket：一条物理连接支持聊天的 session 订阅和 Cron 的 `topic: "cron"` 订阅。

Cron 事件：

- `cron.task.changed`：任务创建、更新、删除、启用状态、校验状态或 `nextRunAt` 变化。
- `cron.execution.changed`：每个 execution 的状态变更与最小展示字段。

客户端在首次订阅、重连或窗口重新显示后，以 HTTP 获取任务和执行历史的权威快照，再接受增量 WS 事件。WS 不承载 CRUD 或历史查询。

## 验收与测试

- 服务冷启动后，即使从未打开 Cron 页面，也能触发已有任务。
- 长任务跨越下一个周期时，只产生 `skipped`，不启动第二个 Agent。
- 休眠唤醒后每个任务最多执行一次。
- 正常退出取消运行任务并留下 `interrupted`；模拟服务重启也正确恢复该状态。
- `failed`、`timeout`、`skipped` 均持久化并能显示；不触发自动重试。
- WS Cron topic 支持订阅、取消订阅和重连；HTTP 快照与重复事件不会导致 UI 状态错误。
- 新任务与更新拒绝非法表达式；旧任务在启动扫描后被禁用并显示原因。

## 范围外

- 多进程/多设备分布式调度。
- 自动重试、重试退避或失败告警策略。
- 为 Cron 单独建立 WebSocket 连接。
- 将调度器迁移到 Electron 主进程。
