# SSE 流式输出后台存活与重连恢复 — 设计稿

- 日期：2026-07-11
- 状态：Draft
- 范围：agent streaming 生命周期与 renderer 连接解耦，支持系统休眠/合盖/网络中断后 renderer 无缝重连续传

## 背景

当前 SSE 流式输出用 `fetch + ReadableStream`（renderer → `127.0.0.1` Next.js server utilityProcess）。系统休眠/合盖/屏幕关闭时，OS 挂起进程并中断 TCP，renderer 的 `reader.read()` 抛网络错误，流直接进入 `phase: 'error'` 终态，用户看到"网络错误"，必须手动重发消息。

根因有三：
1. `route.ts:67-70` 把 `request.signal`（renderer 连接断开）的 abort 转发给 agent，导致 renderer 一断、agent 即停。
2. `stream.tee()` 的 `streamForClient` 这路在 renderer 断开后无法被新连接重新接入。
3. stream 状态全在 renderer 内存（`globalThis.__streamSessionManager__`），无持久化、无重连。

有利基础：agent 已运行在 server utilityProcess（独立于 renderer）；`streamForCollect` 已将输出持久化到 DB；SDK 有 `sdk_session_id` 支持对话恢复。

## 目标 / 非目标

**目标：**
- agent 在 renderer 断开（休眠/合盖/网络抖动/renderer 崩溃）后继续运行，输出持续写入 DB
- renderer 恢复后自动重连，恢复 streaming UI，无需用户手动重发
- 叠加 `powerSaveBlocker` 减少空闲休眠导致的断连频率

**非目标：**
- 不做跨设备/跨进程的 agent 迁移（agent 仍在单个 server 进程）
- 不实现 agent 执行过程中的"暂停/恢复"（OS 休眠时的进程挂起由 OS 管理，唤醒后自然继续）
- 不重构 SDK 本身

## 决策汇总

| 维度 | 决策 | 依据 |
|---|---|---|
| stream 归属 | server 侧 registry 拥有 stream，renderer 是订阅者 | 解耦 agent 生命周期与 renderer 连接 |
| fan-out 机制 | 自维护 `ServerStreamState`（subscribers），取代 `stream.tee()` | tee 在一路断开后会内存膨胀，且不支持新 reader 接入 |
| snapshot 归属 | server 维护权威 snapshot，resume 时全量下发 | renderer 断开期间 snapshot 仍在 server 持续更新 |
| resume 策略 | snapshot 全量恢复 + 注册后实时推送（无需事件缓冲区） | Node 单线程：subscribe 原子地「clone snapshot → 注册 subscriber」，clone 后的新事件由 fan-out 推送，不丢不重 |
| agent abort 触发 | 仅 interrupt API + server 侧 idle timeout；renderer 断开不 abort | renderer 断开不应终止 agent |
| 重连触发 | `reader.read()` 异常结束且非主动 abort → 判定意外断开 → 自动重连 | 区分用户主动停止与意外断开 |
| 重连退避 | 指数退避 1s→2s→4s→8s，上限 30s，无限重试直到 stream 结束 | OS 休眠可能持续数小时，需耐心重试 |
| powerSaveBlocker | stream 活跃期间 `prevent-app-suspension`（引用计数） | 屏幕可关但系统尽量不睡，减少断连 |
| backgroundThrottling | BrowserWindow 设为 `false` | 防止 renderer 定时器被过度节流影响 idle 检查 |

## 架构

### 当前架构（问题）

```
renderer                    Next.js server (utilityProcess)
  ├─ fetch POST /api/chat ──→ route.ts
  │   reader.read() 循环       ├─ streamChat() → SDK agent
  │                             ├─ stream.tee()
  │   ← streamForClient ────── ├─ streamForClient → Response(SSE)
  │                             └─ streamForCollect → DB 持久化
  │   request.signal abort ──→ agent abort  ❌（renderer 断 = agent 停）
  └─ stream-session-manager
      （状态全在 renderer 内存）
```

### 目标架构

```
renderer                    Next.js server (utilityProcess)
  ├─ fetch POST /api/chat ──→ route.ts
  │   (启动 agent,            ├─ streamChat() → SDK agent
  │    返回首个订阅 SSE)       ├─ StreamRegistry.register(sessionId, agentStream)
  │                             │   ├─ 单 reader 消费 agent stream
  │   ← SSE (订阅者 1) ─────── ├─   ├─ 每 event: 更新 snapshot + 写缓冲区 + fan-out 所有订阅者 + 持久化 DB
  │                             │   └─ subscribers: Set<SSE writer>
  │                             └─ 返回订阅者 1 的 SSE
  │
  │  ┌─ 断开(休眠/合盖) ─┐
  │  │  reader 抛错      │    agent 继续跑 ✅（registry 持有，不受 renderer 影响）
  │  │  检测非主动 abort │    snapshot 继续更新，DB 继续写入
  │  │  → 触发重连       │
  │  └──────────────────┘
  │
  ├─ GET /api/chat/sessions/:id/stream (重连)
  │   ← snapshot 全量 + 缓冲区 replay + 后续 SSE (订阅者 2)
  │
  └─ stream-session-manager
      （snapshot 从 server 接收，renderer 为缓存层）
```

## 核心组件

### 1. StreamRegistry（新模块 `src/lib/stream-registry.ts`）

server 进程全局单例，管理所有活跃 stream。

```typescript
interface ServerStreamState {
  sessionId: string;
  sdkSessionId: string;
  snapshot: SessionStreamSnapshot;       // 权威 UI 状态（streamingBlocks + phase + ...）
  subscribers: Map<string, Subscriber>;  // 活跃 SSE 订阅者
  abortController: AbortController;      // 仅 interrupt/idle 触发
  lastEventTime: number;
  startedAt: number;
  collector: StreamCollector;             // DB 持久化（原 _stream-collector 逻辑）
}

interface Subscriber {
  id: string;
  controller: ReadableStreamDefaultController;  // SSE Response 的 controller
}
```

**核心方法：**
- `register(sessionId, agentStream, opts)` — 创建 state，启动单 reader 消费循环
- `subscribe(sessionId)` — 原子操作：clone snapshot → 注册 subscriber → 返回 SSE ReadableStream（先发 snapshot 全量，后续由 fan-out 推送实时事件）
- `unsubscribe(sessionId, subscriberId)` — 移除订阅者（renderer 断开）
- `interrupt(sessionId)` — abort agent + 清理
- `getStatus(sessionId)` — 返回是否有活跃 stream + snapshot（供 renderer 查询）

**消费循环（单 reader，fan-out）：**
```
for await (chunk of agentStream) {
  event = parseSSE(chunk)
  applyEventToSnapshot(state.snapshot, event)   // 原 stream-blocks 逻辑
  for (sub of state.subscribers) sub.enqueue(formatSSE(event))
  state.collector.persist(event)                // 原 _stream-collector 逻辑
  state.lastEventTime = Date.now()
}
// stream 结束：标记 snapshot.phase，通知所有订阅者，schedule GC
```

**subscribe 的原子性保证（Node 单线程）：**
```
subscribe(sessionId):
  state = registry.get(sessionId)
  snapshot = clone(state.snapshot)     // ① 快照当前状态
  subscriber = new Subscriber()         // ② 创建订阅者
  state.subscribers.add(subscriber)     // ③ 注册（此后 fan-out 自动推送）
  subscriber.enqueue(formatSnapshotEvent(snapshot))  // 发送快照
  return subscriber.readableStream
```
①-③ 之间无 `await`，同步执行 → clone 后、注册前不会产生新事件（单线程） → snapshot 与实时流无重叠、无遗漏。

### 2. route.ts 改造

**POST `/api/chat`（启动/首次订阅）：**
```
1. 校验 session（acquireSessionLock，保持不变）
2. streamChat() 获取 agent stream
3. StreamRegistry.register(sessionId, agentStream) → 创建 state
4. const sseStream = StreamRegistry.subscribe(sessionId) → 获取首个订阅 SSE
5. return new Response(sseStream, { 'Content-Type': 'text/event-stream' })
```
- **不再**把 `request.signal` abort 转发给 agent
- `request.signal`（renderer 断开）→ 仅 `StreamRegistry.unsubscribe(sessionId, subscriberId)`

**GET `/api/chat/sessions/:id/stream`（重连端点，新）：**
```
1. 查 StreamRegistry.getStatus(sessionId)
2. 无活跃 stream → 404（renderer 走 DB 加载分支）
3. 有活跃 → const sseStream = StreamRegistry.subscribe(sessionId)
4. return new Response(sseStream, { 'Content-Type': 'text/event-stream' })
   （subscribe 内部原子地 clone snapshot 全量下发，此后 fan-out 推送实时事件）
```

**GET `/api/chat/sessions/:id/stream-status`（轻量查询，新）：**
```
→ { active: boolean, phase?: string, startedAt?: number }
```
renderer 用此判断是否需要重连，避免盲目打 resume 端点。

### 3. idle timeout 迁移到 server 侧

当前在 renderer（`stream-session-manager.ts:79-86`，5s 轮询，1h 超时）。迁移到 StreamRegistry：
```
setInterval(() => {
  for (state of registry.all()) {
    if (Date.now() - state.lastEventTime > IDLE_TIMEOUT_MS) {
      registry.interrupt(state.sessionId)
    }
  }
}, 5000)
```
renderer 侧的 idle 检查移除（或保留为兜底，但 server 为权威）。

### 4. renderer 重连逻辑（`stream-session-manager.ts` 改造）

**`startStream` 流程调整：**
```
1. POST /api/chat → 获取首个 SSE（保持 fetch + reader 循环）
2. 启动 reader 循环（consumeSSEStream）
```

**重连检测（在 reader 循环的 catch/done 分支）：**
```
reader.read() 异常或 done:
  if (stream.abortController.signal.aborted) → 用户主动停止，不重连
  else → 意外断开，启动重连流程
```

**重连流程（新增 `resumeStream` 函数）：**
```
1. GET /api/chat/sessions/:id/stream-status
2. inactive → stream 已结束，从 DB 加载最终消息（原 fetchMessagesWithRetry）
3. active → GET /api/chat/sessions/:id/stream
   a. 首个事件为 snapshot 全量 → 用 snapshot 重置 UI streamingBlocks
   b. 后续实时事件 → 正常处理（fan-out 自动推送，无遗漏）
4. 若此连接又断 → 退避后重试（1s→2s→4s→8s→...上限 30s）
```

**UI 状态：** 重连期间 snapshot.phase 标记为特殊态（如 `reconnecting`），UI 显示"重新连接中..."，不报错。

### 5. powerSaveBlocker（`electron/main.ts` + IPC）

```
main.ts:
  let blockerId: number | null = null
  const activeSessions = new Set<string>()

  ipcMain.handle('stream:power-blocker-start', (_, sessionId) => {
    activeSessions.add(sessionId)
    if (blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension')
  })
  ipcMain.handle('stream:power-blocker-stop', (_, sessionId) => {
    activeSessions.delete(sessionId)
    if (activeSessions.size === 0 && blockerId !== null) {
      powerSaveBlocker.stop(blockerId); blockerId = null
    }
  })

preload.ts:
  expose: streamPowerBlockerStart(sessionId), streamPowerBlockerStop(sessionId)

stream-session-manager.ts:
  startStream → invoke('stream:power-blocker-start', sessionId)
  stream 结束 → invoke('stream:power-blocker-stop', sessionId)
```

引用计数支持多 session 并发。`prevent-app-suspension` 允许屏幕关闭（省电），仅阻止系统空闲休眠。

### 6. BrowserWindow backgroundThrottling

`electron/main.ts` 创建 BrowserWindow 时：
```typescript
webPreferences: { backgroundThrottling: false, ... }
```
防止窗口隐藏时 renderer 定时器被过度节流。

## 数据流：完整重连场景

```
T0  用户发消息 → POST /api/chat → agent 启动 → SSE 流式输出中
T1  用户合盖 → OS 休眠 → TCP 断
T2  renderer reader.read() 抛错 → 判定意外断开 → 进入重连（退避等待）
    --- OS 休眠期间，server agent 也被挂起（OS 层面，非 abort）---
T3  开盖 → OS 唤醒 → server agent 从挂起点继续执行
T4  renderer 重连定时器触发 → GET stream-status → active
T5  GET /api/chat/sessions/:id/stream
    → 收 snapshot 全量：UI 立即恢复到当前 streaming 状态
    → 接实时事件：继续正常 streaming（fan-out 自动推送）
T6  agent 完成 → snapshot.phase = completed → DB 写入最终消息 → renderer 同步
```

## 错误处理

| 场景 | 处理 |
|---|---|
| resume 端点 404（stream 已结束） | 从 DB 加载最终消息（`fetchMessagesWithRetry`），结束 UI streaming |
| resume 期间 agent 完成 | snapshot 下发 `phase: completed`，renderer 走正常完成流程 |
| 重连超过最大次数（可选） | 显示"连接失败，点击重试"，保留已收到内容 |
| agent 在 renderer 断开期间出错 | snapshot 含 `errorCode`，renderer 恢复后展示错误 |
| server 进程重启（极端） | registry 丢失 → resume 404 → 从 DB 加载已有内容 |

## 测试策略

**单元测试（`node:test`）：**
- StreamRegistry: register/subscribe/unsubscribe/getStatus/interrupt
- snapshot 构建：事件序列 → 正确 snapshot
- subscribe 原子性：snapshot clone 后注册前的事件不丢不重
- fan-out：多订阅者均收到事件

**集成测试：**
- 模拟 renderer 断开：subscribe 后 abort → agent 继续 → 新 subscribe 收到 snapshot + buffer
- 模拟 agent 完成：无订阅者时完成 → DB 正确写入 → 新查询返回最终态

**手动验证场景：**
- 发消息 → 合盖 → 等 10s → 开盖 → UI 自动恢复 streaming
- 发消息 → 系统空闲休眠 → 唤醒 → UI 自动恢复
- 发消息 → 拔网线 → 插回 → UI 自动恢复（loopback 场景下模拟网络抖动）

## 实施阶段（建议分 4 个 PR）

| 阶段 | 内容 | 可独立交付 |
|---|---|---|
| 1 | StreamRegistry + snapshot 逻辑迁移 + route.ts 解耦 abort | ✅ agent 后台存活（但 renderer 断开后仍报错，需手动刷新） |
| 2 | resume 端点 + renderer 重连逻辑 | ✅ 自动重连恢复（核心价值交付） |
| 3 | powerSaveBlocker + backgroundThrottling | ✅ 减少断连频率 |
| 4 | 清理：移除 renderer 侧 idle 检查、旧 streamForClient 路径 | ✅ 代码整洁 |

## 兼容性

- `streamForCollect` → DB 持久化逻辑保持不变（从 tee 迁移到 registry 内部调用）
- `sdk_session_id` resume 机制不变
- session lock 机制不变
- 现有消息 DB schema 不变
