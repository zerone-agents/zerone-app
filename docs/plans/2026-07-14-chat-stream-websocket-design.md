# Chat Stream WebSocket 替代 SSE 设计

## 背景与目标

当前 chat stream 使用 `text/event-stream`（SSE）从 Next.js standalone server 向 renderer 推送 agent 输出。
打包后的 Electron 环境里 SSE 半开连接检测不可靠，导致断连后重连失败。

目标：用 WebSocket 替换 chat stream 的 SSE，实现协议级双向心跳、快速断连检测和稳定重连。

## 范围

仅替换 chat stream 相关的 SSE：
- `POST /api/chat` 的 SSE 响应体
- `GET /api/chat/sessions/[id]/stream` 的 SSE 订阅

其他 SSE 路由（cron、cli-tools、files watch、compact）保持不变。

## 方案

在 Next.js 进程中启动一个独立的 WebSocket server，前端直接连接。

### 1. 端口与生命周期

- Electron 主进程启动 Next.js 时额外分配一个空闲端口 `WS_PORT`
- 通过环境变量 `YIONE_WS_PORT` 传给 Next.js 进程
- Next.js 启动脚本（`server.js` / 自定义入口）读取该变量，启动 `ws` server
- WebSocket server 与 HTTP Next.js server 同进程，可共享内存中的 `StreamRegistry`

### 2. 连接建立

1. 用户发送消息后，前端先 `POST /api/chat` 启动 stream（与现在一致）
2. 后端注册 `StreamRegistry` 后返回 `200 OK`，响应体中不包含 SSE 流
3. 后端通过 WebSocket 向该 session 的客户端推送 stream 事件
4. 若客户端在 stream 活跃期间断开，重连 WebSocket 并发送 `resume` 消息，携带 `sessionId`

### 3. 消息协议

WebSocket 传输 JSON 消息：

| 类型 | 方向 | 说明 |
|------|------|------|
| `ping` | S -> C | 服务端心跳 |
| `pong` | C -> S | 客户端心跳响应 |
| `hello` | C -> S | 连接建立后发送，可选携带 sessionId 列表 |
| `snapshot` | S -> C | 全量状态同步，用于重连恢复 |
| `chunk` | S -> C | 单个 SSE 事件（text/reasoning/tool_use/tool_result/...） |
| `completed` | S -> C | stream 正常结束 |
| `stopped` | S -> C | stream 被中断/用户停止 |
| `error` | S -> C | stream 错误，含 errorCode 和错误信息 |
| `subscribe` | C -> S | 客户端订阅某个 session 的 stream |
| `unsubscribe` | C -> S | 取消订阅 |

### 4. 后端架构

新增组件：
- `src/lib/ws-server.ts`：基于 `ws` 库的 WebSocket server 封装
- `src/lib/ws-subscriber.ts`：WebSocket 侧的 subscriber 实现，替代 SSE 的 `ReadableStream`
- `src/lib/stream-registry-ws.ts` 或扩展 `StreamRegistry`：支持 WebSocket subscriber

`StreamRegistry` 改动：
- 注册 stream 时同时支持 SSE subscriber 和 WebSocket subscriber
- 新增 `subscribeViaWebSocket(sessionId, wsConnection, opts)` 方法
- 内部 fan-out 时统一向所有 subscriber 推送

### 5. 前端架构

新增/修改组件：
- `src/hooks/useChatWebSocket.ts`：管理 WebSocket 连接、自动重连、ping/pong
- `src/hooks/useStreamSubscription.ts`：从 WebSocket 事件驱动 UI，替代 `consumeSSEStream`
- 保留 `StreamRegistry` 重连语义，但 `resumeStream` 改为发送 `subscribe` 消息

重连策略：
- 心跳超时（如 15s 未收到服务端 `ping`）即认为断连
- 断连后指数退避重连
- 重连成功后发送 `subscribe` 消息并携带 sessionId，服务端回复 `snapshot`

### 6. 断连与恢复

- 客户端 WebSocket 断开会触发 `close` 事件，前端立即进入 reconnecting 状态
- 服务端 `ws` 连接关闭时清理对应 subscriber，但不 abort agent stream（与现在 SSE 一致）
- 重连后服务端推送最新 `snapshot`，然后继续推送后续 `chunk` / `completed` / `error`

### 7. 与现有修复的兼容性

已合并的 `fix/user-stop-no-error` 改动继续生效：
- 用户点击 Stop 时通过 HTTP `POST /api/chat/interrupt` 中断
- `isUserStopped` 状态仍用于区分用户停止和被动断连
- 后端启动时重置 `runtime_status` 的逻辑保留，作为 WebSocket 不可用时的兜底

## 风险与回退

- 风险：打包后 `ws` 原生模块需要在 Electron 的 Node ABI 下编译；postinstall 脚本已处理 better-sqlite3，可类似处理 `ws`（通常 `ws` 是 JS + 可选 bufferutil/utf-8-validate，无需 Electron 重编译）
- 风险：Next.js standalone 的 HTTP server 和并行的 WebSocket server 可能竞争端口或生命周期管理
- 回退：保留 SSE 路由作为可选 fallback，通过 feature flag 切换

## 测试计划

1. 单元测试：测试 `useChatWebSocket` 的重连和消息分发
2. 单元测试：测试 `StreamRegistry` 的 WebSocket subscriber fan-out
3. 冒烟测试：打包后发送长消息，手动断开网络/切换应用，验证自动重连
4. 回归测试：用户停止、权限请求、工具结果、错误恢复等场景

## 建议实现顺序

1. 在 Next.js 启动脚本中启动 `ws` server
2. 实现 `StreamRegistry` 的 WebSocket subscriber 支持
3. 实现 `useChatWebSocket` 前端 hook
4. 修改 `useStreamSubscription` 使用 WebSocket
5. 删除 renderer chat SSE 路由与 fallback，仅保留后端对 Agent SDK 流的消费
6. 添加测试和打包验证
