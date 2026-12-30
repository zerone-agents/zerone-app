# P1 设计方案：统一关闭流程与受控重启（#310 follow-up）

> 基线：`origin/main` `4ce01d8`（已含 P0 PR #311 与 SDK 4.3.0）
> 关联 Issue：`zerone-agents/zerone-app#310`（P0 合并已自动关闭 #310，后续 P1 PR 将显式关联 #310）
> 评审目标：回应 `@小 C#7534` 首轮评审要求（`/Zerone#8641/Development/#1#414`）
> 当前范围：**仅设计文档**，不含实现代码；不改写 P0 `stream_generations` 四态与 `session_continue_claims` 唯一领取契约。

---

## 1. 背景与现状核查（基线 `4ce01d8`）

### 1.1 四个退出/重启入口的现状

| # | 入口 | 代码位置 | 当前触发路径 | 当前缺陷 |
|---|------|----------|--------------|----------|
| 1 | **更新安装** | `electron/main.ts:1604-1607` → `electron/updater.ts:222-225` | 渲染进程 `UpdateButton.tsx` 确认 → `updater.quitAndInstall()` → IPC `updater:install` → 先置 `forceQuit = true` → `autoUpdater.quitAndInstall(true, true)` | 提前置 `forceQuit = true` 导致 `before-quit` 在 `main.ts:1942` 直接早退；**完全跳过** `/api/chat/shutdown`、`terminalManager.killAll()`、`stopBridge()`、`stopCronRuntime()`、`killServer()` |
| 2 | **显式重启** | `electron/main.ts:1760-1771` | 设置页 `GeneralSection.tsx:206` → `app.restart()` → IPC `app:restart` → `setTimeout(() => { app.relaunch(); app.quit(); }, 50)` | 未先确认任务/持久化重启意图；若与其他退出入口并发，`app.relaunch()` 可能重复调用或与 `forceQuit` 竞争；仅在 `before-quit` 走默认停服路径 |
| 3 | **普通退出** | `electron/main.ts:1939-1967` | 系统菜单 `Cmd+Q` / `app.quit()` → `app.on('before-quit')` → `e.preventDefault()` → `isQuitting = true; forceQuit = true` → `stopActiveChatSessionsForQuit()`（5s 超时）→ `terminalManager.killAll()` → `destroyTray()` → `mainControlServer.close()` → `stopBridge()` → `stopCronRuntime()` → `killServer()` → `app.exit(0)` | `POST /api/chat/shutdown` 响应体被 `res.resume()` 丢弃（`main.ts:428`），主进程**无法得知**是否排空成功或哪些代次超时；未写入退出意图；不弹用户确认 |
| 4 | **托盘退出** | `electron/main.ts:589-600` | 托盘菜单 `tray.quit` 点击 → `forceQuit = true` → `mainWindow.show()` → `stopBridge()` → `destroyTray()` → `stopCronRuntime()` → `killServer()` → `app.quit()` | **完全跳过** `stopActiveChatSessionsForQuit()`、`terminalManager.killAll()`、`globalShortcut.unregisterAll()`、`mainControlServer.close()`；且置 `forceQuit = true` 跳过 `before-quit` |

### 1.2 关窗驻留现状

- `electron/main.ts:1084-1094`：`mainWindow.on('close')` 在 `!forceQuit` 时 `e.preventDefault()` 并 `mainWindow.hide()`，首次提示托盘驻留；
- `src/__tests__/unit/tray-close-behavior.test.ts` 明确约束不暴露 `closeBehavior` 设置；
- 关窗驻留期间后端 Utility Process 和 `StreamRegistry` 保持运行，**不触发退出流程、不中断会话、不另起代次**。P1 保持此行为不变。

### 1.3 服务端与 P0 基线核查

- `src/app/api/chat/shutdown/route.ts`：
  - 校验 `Authorization: Bearer ${ZERONE_CRON_SHUTDOWN_TOKEN}`（开发模式允许 loopback）；
  - 获取 `registry.getActiveSessionIds()`、全局 `getPendingCollects()`、`registry.waitForCompletion(sessionId)`；
  - 对活跃会话调用 `registry.interrupt(sessionId)`，等待最多 `SHUTDOWN_DRAIN_MS = 4_000`；
  - 返回 `{ drained: boolean, interruptedSessionIds: string[] }`。
  - **现状缺口**：不返回逐会话/逐代次排空结果与持久化证明；不区分 `user_cancel` 与优雅关闭中断；未在中断前先「停接」新发送/新续跑；未支持携带关闭批次 ID（`shutdownId`）与用户选择/否决。
- `src/lib/db/migrations.ts` 中 P0 已落库的表与字段：
  - `stream_generations`：保留真实四态 `state IN ('running', 'terminal-awaiting-persist', 'persisted-awaiting-reconciliation', 'reconciled')`（**无 `active` 态，无 `sealed` 列**；r2 中提及的 `sealed=1` 在 `4ce01d8` 对应持久化证明：`commit_token IS NOT NULL AND state IN ('persisted-awaiting-reconciliation','reconciled')`）。独立元数据列已存在：`origin_kind`、`stop_intent`、`business_outcome`、`continuable`、`chain_id`、`auto_continue_used`、`last_activity_at`、`bound_*`、`stream_end_evidence`、`holder_lock_id`、`bound_branch_id`、`pending_steer`。
  - `session_continue_claims`：主键 `(session_id, parent_generation_id)`，已含 `chain_id`、`owner_prompt_id`、`reason`（`'manual'|'update_restart'|'graceful_restart'|'crash_recovery'`）、`from_version`、`armed_at`、`expires_at`、`status`（`'pending'|'claimed'|'dispatched'|'completed'|'expired'|'rejected'|'uncertain'`）、`child_generation_id`、`reject_reason`、`dispatched_at`、`dispatch_attempts`、`owner`、`dispatcher`、`preparation_id`。
  - `session_continue_preparations`、`session_pending_steers`、`session_continue_stop_failures`、`session_input_recovery`。
- `src/app/api/chat/continue/route.ts`：已要求必传 `sessionId` 和 `expectedGenerationId`，使用 `ContinueClaimStore` 单例领取 + 条件 CAS + 绑定摘要核验。

---

## 2. 统一可重入关闭状态机与四入口并发去重

### 2.1 状态机设计（Electron 主进程单飞协调器）

新增独立模块 `electron/shutdown-coordinator.ts`（实施阶段落地），收口上述 4 个入口。主进程只维护唯一一份 `ShutdownCoordinator` 实例。

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> awaiting_confirmation: 入口触发(需确认/有候选任务)
  idle --> persisting_intent: 入口触发(无候选或已携决定)
  awaiting_confirmation --> idle: 用户取消关闭(aborted)
  awaiting_confirmation --> persisting_intent: 用户确认关闭(含勾选/否决结果)
  persisting_intent --> draining: 意图已持久化(或场景B降级为无授权退出)
  draining --> stopping_services: 排空完成或超时汇总完毕
  stopping_services --> exiting: 停服/清理完成
  exiting --> [*]: 仅执行一次 quitAndInstall / relaunch+exit(0) / exit(0)
```

关键阶段约束：
1. **`idle`**：正常运行；关窗隐藏到托盘不离开 `idle`。
2. **`awaiting_confirmation`**：向渲染进程发送候选安全交互任务列表并等待用户确认；**不调用** `/api/chat/shutdown`，不置 `forceQuit = true`。
3. **`persisting_intent`**：先让服务端**停接**新 `/api/chat` 与新 `/api/chat/continue` 请求，再在一个 SQLite 事务中原子写入本次退出批次意图与用户勾选/否决决定（含 `shutdownId`、`intent`、`fromVersion`、每个任务的 `approved` / `vetoed`）。
4. **`draining`**：仅对停接时刻快照到的活跃代次逐个发送中断信号（非 `user_cancel`，保持 `stop_intent='none'`，除非该代次本身已有 `user_cancel`），等待其 collector 落盘并回读持久化证明；逐代次记录 `drained_with_proof` / `drain_timeout` / `already_user_cancelled` / `persist_failed`。
5. **`stopping_services`**：严格按序执行且每步幂等：`globalShortcut.unregisterAll()` → `terminalManager.killAll()` → `destroyTray()` → `mainControlServer.close()` → `stopBridge()` → `stopCronRuntime()` → `killServer()`。
6. **`exiting`**：**只执行一次**最终退出动作，按当前最高优先级意图分派：
   - `update_install` → `autoUpdater.quitAndInstall(true, true)`（此时 `forceQuit = true`，`before-quit` 直接放行且不重复清理）；
   - `restart` → `app.relaunch()`（仅一次）+ `app.exit(0)`；
   - `quit` → `app.exit(0)`。

### 2.2 意图优先级升级规则（只升不降）

```ts
type ShutdownIntent = 'quit' | 'restart' | 'update_install';
const INTENT_PRIORITY: Record<ShutdownIntent, number> = {
  quit: 1,
  restart: 2,
  update_install: 3,
};
```

合并规则：
- 当任意入口调用 `requestShutdown({ source, intent, ... })` 时：
  - 若当前处于 `idle`：创建新的 `shutdownId = randomUUID()`，保存唯一 `inFlightPromise`，按流程推进。
  - 若当前已有 `inFlightPromise`：
    - **绝不创建第二个关闭流程**，直接复用同一个 `inFlightPromise`；
    - 比较优先级：仅当 `INTENT_PRIORITY[incoming] > INTENT_PRIORITY[current]` 时执行**意图升级**（例如 `quit` → `restart` → `update_install`），**绝不降级**（例如 `update_install` 进行中又收到 `Cmd+Q` / `before-quit` / 托盘退出，保持 `update_install`）；
    - 若升级发生在 `awaiting_confirmation` 阶段：刷新对话框标题与默认勾选策略提示（如从「退出」升为「重启并安装更新」），保留用户已经**明确取消勾选（否决）**的任务，绝不因升级把用户已否决的任务重新勾上；
    - 若升级发生在 `persisting_intent` 或 `draining` 阶段：
      - `restart` → `update_install` 或 `quit` → `restart`/`update_install`：在进入 `exiting` 前若仍能写 DB，追加更新退出批次的最终 `intent` 与 `targetVersion`；**若最终动作写入失败或已过 `persisting_intent` 且无法保证版本/意图一致性，只允许升级进程退出动作（如完成安装），严禁隐式扩大自动续跑授权集合**——即**原退出批次未授权的任务绝不因意图升级被自动补授权**；
    - **绝不重复调用** `POST /api/chat/shutdown`、`app.relaunch()` 或 `autoUpdater.quitAndInstall()`。

### 2.3 四入口并发/先后触发去重表

| 并发/先后组合 | 最终意图 | `/api/chat/shutdown` 次数 | `relaunch` / `quitAndInstall` 次数 | 行为说明 |
|---------------|----------|--------------------------|------------------------------------|----------|
| `before-quit` + `tray.quit` | `quit` | 1 | 0 | 共享同一 `inFlightPromise`，后者直接等待前者完成 |
| `before-quit` + `app:restart` | `restart` | 1 | `relaunch` × 1 | `quit` 升为 `restart`；仅一次排空、一次停服、一次 `relaunch` |
| `app:restart` + `before-quit`（由 `app.quit()` 触发） | `restart` | 1 | `relaunch` × 1 | `before-quit` 检测到 `coordinator.isRunning()` 时 `e.preventDefault()` 并直接返回，不二次清理 |
| `updater:install` + `before-quit` | `update_install` | 1 | `quitAndInstall` × 1 | `quitAndInstall` 前已完成统一停接/意图落库/排空/停服；进入 `exiting` 后置 `forceQuit = true`，`before-quit` 直接放行 |
| `tray.quit` + `updater:install` | `update_install` | 1 | `quitAndInstall` × 1 | `tray.quit` 先触发，随后更新安装升级为 `update_install`，不重复发 shutdown，最后执行一次 `quitAndInstall` |
| `app:restart` + `updater:install` | `update_install` | 1 | `quitAndInstall` × 1 | 优先完成更新安装，不触发独立的 `app.relaunch()`（`autoRunAppAfterInstall=true` 负责安装后拉起） |
| `updater:install` 进行中用户再点 `update` | `update_install` | 1 | `quitAndInstall` × 1 | IPC 返回同一状态（`alreadyInProgress: true`），按钮保持 disabled |
| 任意入口在 `awaiting_confirmation` 时用户点「取消」 | 恢复 `idle` | 0 | 0 | 清除 `inFlightPromise`，不置 `forceQuit`，服务端未停接，所有任务继续运行 |

> **关键不变量**：`forceQuit` 仅在状态机进入 `exiting` 阶段、准备放行系统退出时才允许置为 `true`。`updater:install` 和 `tray.quit` **严禁**在调用 `ShutdownCoordinator` 前提前置 `forceQuit = true`。

---

## 3. 三种失败/否决场景矩阵（核心评审项）

下表严格回答：在每种异常/否决情况下，**哪些操作必须停止**、**哪些状态可在下次启动时恢复**。

| 场景 | 子情况 | 必须立即停止的操作 | 允许继续/执行的操作 | 本轮持久化动作 | 下次启动呈现与可恢复状态 |
|------|--------|--------------------|---------------------|----------------|--------------------------|
| **A. 用户否决** | **A1. 取消关闭**（点击对话框「取消」或关闭对话框） | 停止本次关闭流程；**不**停接服务、**不**发 `/api/chat/shutdown`、**不**置 `forceQuit`、**不**写自动续跑授权 | 保持应用与全部活跃会话正常运行；状态机回到 `idle` | 无（若之前未写入则保持空） | 不发生重启；正常继续 |
| **A. 用户否决** | **A2. 取消勾选部分/全部任务后确认退出** | 对**取消勾选的任务**：严禁写入自动续跑授权；严禁生成 `status='pending'` 的 `session_continue_claims`；严禁下次启动自动派发 | 正常推进停接、持久化意图、排空、停服、退出；对仍被勾选且符合安全条件的任务保留自动续跑授权 | 在同一 SQLite 事务中写入：`shutdown_batches` 记录本次选择；对取消勾选的任务显式写 `user_vetoed=1`（`decision='vetoed'`），或若已存在旧 `pending` claim 则条件 CAS 置 `status='rejected', reject_reason='user_vetoed'` | 被否决任务**绝不自动续跑**；UI 展示中断提示 + 保留**手动「一键继续」**入口（仍走 P0 `POST /api/chat/continue` 校验 `expectedGenerationId` 与所有安全红线） |
| **A. 用户否决** | **A3. 否决结果持久化失败**（用户取消勾选后，写入否决记录报 I/O / 锁超时 / 磁盘满） | **立即停止自动续跑授权**（**fail-closed**：绝不允许「未写入否决就当成默认勾选」）；禁止为该批次任何任务生成/保留 `pending` 自动续跑 claim | 若用户仍在对话框，提示「无法保存选择，退出后不会自动继续」并允许「取消关闭」或「仍要退出（不自动续跑）」；已无交互时按**全批次不自动续跑**继续停服退出 | 不写任何自动授权；尽力记录主进程诊断日志与本地无敏感路径的 marker 文件（即使 marker 也失败，因 DB 无 `armed` 授权，默认不自动续跑） | **所有任务均不自动续跑**；按普通中断处理，仅保留手动「一键继续」 |
| **B. 退出意图写入失败** | DB 不可写 / SQLite `SQLITE_FULL` / `SQLITE_READONLY` / `SQLITE_BUSY` 超时 / 磁盘满 | **严禁默许自动续跑**；停止写入任何 `session_continue_claims`；停止在无持久化意图时承诺「重启后将自动继续」 | 仍应**先停接**并尽力调用 `/api/chat/shutdown` 排空活跃代次与停服；向用户展示明确安全提示：「无法保存重启继续意图（如磁盘空间不足或数据库只读），应用将正常退出，重启后需要手动继续任务」；更新安装/显式重启场景在仍可交互时优先让用户选择「取消退出」或「继续退出（不自动续跑）」 | 不写授权；若已有历史未消费的旧批次 `pending` 自动续跑 claim（非本轮），**不得复用**（启动校验要求与最新 `shutdown_batches` 匹配或已过期/版本不符即废弃） | 启动时无有效授权记录 → **按无授权/普通中断处理**；绝不自动派发；UI 仅展示中断状态与手动「一键继续」入口（并在必要时提示磁盘/存储异常） |
| **C. 部分代次排空超时** | **C1. 超时窗口内已排空且持久化证明完整的代次** | 若该代次实际已完成（`business_outcome='completed'`），禁止再自动续跑；若已存在 `stop_intent='user_cancel'` 或 `pendingPermission`/`pendingQuestions`，禁止自动续跑 | 标记该代次在本批次中为 `drained_with_proof`；继续收尾其他代次与停服 | 仅当满足 **全部条件** 才允许保持 `approved` 待续跑资格：① `interrupted_at IS NOT NULL`；② `stop_intent = 'none'`；③ `business_outcome = 'interrupted'`；④ `continuable = 1`；⑤ `commit_token IS NOT NULL` 且 `state IN ('persisted-awaiting-reconciliation','reconciled')`（对应 r2 中 `sealed=1` 持久化证明）或满足 P0 干净未首包中断约束；⑥ 无阻塞工具/待审批/待提问；⑦ 用户未否决 | 下次启动在授权有效（未过期、更新安装满足版本变化）前提下，**仅这些代次**可进入受控自动续跑候选，并严格经 P0 `POST /api/chat/continue` 唯一领取 + CAS 派发（一次，且受 `MAX_AUTO_RETRIES=1` 约束） |
| **C. 部分代次排空超时** | **C2. 超时未排空 / 无完成或落盘证明的代次** | **严禁自动续跑**；**严禁强行写入 `commit_token` / 伪造持久化证明（即严禁强标 `sealed=1`）**；**严禁覆盖 `stop_intent`**（尤其是已有的 `user_cancel`）；**严禁假设缺失结果的 tool call 已成功** | 停止等待该代次并继续 `stopping_services`（`killServer` 兜底终止进程，避免桌面应用永久卡死）；在诊断日志和批次结果中记为 `drain_timeout` | 尽力将对应批次任务行更新为 `drain_status='timeout'`、`decision='blocked_drain_timeout'`（若已有 `pending` claim 则条件 CAS 置 `status='uncertain', reject_reason='drain_timeout'`）；**不修改** `stream_generations` 的 `commit_token`、`state` 或 `stop_intent` | 下次启动先由现有对账逻辑收敛遗留 `running`/`terminal-awaiting-persist` 代次为中断态；UI 明确标注「退出时未完成保存 / 结果需确认」，**不自动续跑**；仅提供手动检查与「一键继续」（缺失结果的 tool call 按 P0 规则补「执行中断、结果未知、勿假设成功」占位） |

---

## 4. 默认策略、安全红线与 P0/P2 边界对齐

### 4.1 退出入口默认策略矩阵

| 入口类型 | 是否弹出确认 | 任务列表默认勾选 | 额外校验条件 | 关窗/未授权时行为 |
|----------|--------------|------------------|--------------|-------------------|
| **更新安装**（`updater:install`） | 是（扩展 `UpdateButton` 确认流） | **默认勾选**安全可恢复的交互任务，可逐项取消或全部取消 | **额外校验版本变化**：重启后 `app.getVersion() !== batch.from_version`；若版本未变化（如安装失败/用户取消系统安装器后重开原版本），则**不自动续跑**，保留提示与手动「一键继续」 | 取消安装则留存 `idle` |
| **显式重启**（`app:restart`） | 是（存在安全可恢复任务时展示任务勾选；无任务时直接重启） | **默认勾选**安全可恢复的交互任务，可逐项取消或全部取消 | 校验 `from_version` 合法与批次未过期（TTL 沿用 10 分钟 `CONTINUE_CLAIM_TTL_MS`） | 取消重启则留存 `idle` |
| **普通退出**（`before-quit` / `Cmd+Q`） | 仅在有活跃/可恢复安全任务时提示（默认不自动勾选继续） | **默认关闭**（可单次勾选「下次打开继续」，或未来通过显式设置项开启） | 未勾选时按普通退出处理，不授权自动续跑 | 未授权任务保留中断提示与手动「一键继续」 |
| **托盘退出**（`tray.quit`） | 同普通退出（先唤起主窗口展示确认） | **默认关闭**（可单次勾选「下次打开继续」） | 同普通退出；确认后走同一停服顺序（先停接 → 意图 → 排空 → 停服） | 同普通退出 |
| **关窗驻留**（`mainWindow.on('close')`） | 否 | 不适用 | 服务仍在运行，**不中断、不另起代次** | 隐藏到托盘，保持 `tray-close-behavior.test.ts` 行为 |

### 4.2 安全红线（P1 绝不突破）

以下任一条件命中时，该任务**不得出现在自动续跑默认勾选列表中**，即使被强行传入也必须由服务端拒绝：
1. 存在 `pendingPermission`（待审批工具请求）；
2. 存在 `pendingQuestions`（待回答用户问题）；
3. `stop_intent = 'user_cancel'`（用户主动停止）；
4. 用户在确认列表中取消勾选（`vetoed`）；
5. `origin_kind NOT IN ('interactive', 'continuation')`（如 `cron`、`bridge`、`compact`）；
6. 存在未决 `pending_steer` 或结果不明（`drain_timeout` / `business_outcome = 'failed'` / 缺失关键持久化证明 / 绑定配置漂移）；
7. 已达任务链自动恢复预算上限（`auto_continue_used >= 1`）。

### 4.3 与 P0 / P2 的边界

- **P0（已合入 `4ce01d8`）**：提供底层 `stream_generations` 四态、`session_continue_claims` 唯一领取 + CAS、绑定摘要校验、tool_result 占位投影、以及 `POST /api/chat/continue` 手动续跑能力。**P1 不修改 P0 四态语义与唯一领取契约。**
- **P1（本方案）**：收口 4 个退出/重启入口为统一可重入关闭状态机；实现停接、退出意图与否决持久化、逐代次排空证明核验、更新安装版本变化校验、以及下次启动时对**已获授权且满足全部安全条件**的代次发起受控自动续跑（底层复用 `POST /api/chat/continue`，`reason` 为 `'update_restart'` 或 `'graceful_restart'`）。
- **P2（后续阶段，不在本方案实现）**：异常崩溃 / 强杀自动续跑（并入 `locks.ts` 30s 对账、失主分类、与 P1 共享整条任务链预算 `MAX_AUTO_RETRIES = 1`）。P1 **不启用** `'crash_recovery'` 自动派发，但保留 `chain_id` 与 `auto_continue_used` 记账，确保未来 P2 不会与 P1 各自送出一次重试。

---

## 5. 表结构、API 与 IPC 契约

### 5.1 新增 SQLite 表（最小增量，不改动 P0 表结构语义）

```sql
-- 退出/重启批次表：持久化单次关闭的意图、版本与最终结果
CREATE TABLE IF NOT EXISTS shutdown_batches (
  shutdown_id TEXT PRIMARY KEY,
  intent TEXT NOT NULL CHECK(intent IN ('quit','restart','update_install')),
  source TEXT NOT NULL,
  from_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('intent_persisted','draining','completed','degraded','aborted')),
  global_auto_resume INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 批次内逐任务决策与排空证明表
CREATE TABLE IF NOT EXISTS shutdown_batch_items (
  shutdown_id TEXT NOT NULL REFERENCES shutdown_batches(shutdown_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  generation_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('approved','vetoed','ineligible','blocked_intent_failed','blocked_drain_timeout')),
  drain_status TEXT NOT NULL CHECK(drain_status IN ('pending','drained_with_proof','already_user_cancelled','drain_timeout','persist_failed')),
  has_durable_proof INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(shutdown_id, session_id, generation_id)
);
CREATE INDEX IF NOT EXISTS idx_shutdown_batch_items_session ON shutdown_batch_items(session_id, generation_id);
```

> **为什么需要独立表而不是只靠 `session_continue_claims`**：
> 1. 排空前需要持久化**用户否决**与**退出意图**；此时目标代次尚未中断完成，若直接写 `pending` claim 会在中途崩溃时产生歧义；
> 2. 场景 A2/A3/B/C2 需要清晰审计「为何没自动续跑」（`vetoed` / `blocked_intent_failed` / `blocked_drain_timeout`），同时不污染 P0 `session_continue_claims` 的 `PRIMARY KEY (session_id, parent_generation_id)`（用户下次仍可发起手动 `POST /api/chat/continue`）。

### 5.2 服务端 API 契约

1. **`GET /api/chat/shutdown/candidates`**（内部 loopback + `Authorization: Bearer ${ZERONE_CRON_SHUTDOWN_TOKEN}`）
   - 返回当前活跃或刚进入待排空的会话快照，供确认对话框展示：
     ```json
     {
       "candidates": [
         {
           "sessionId": "...",
           "generationId": "...",
           "title": "...",
           "originKind": "interactive",
           "eligibleForAutoResume": true,
           "blockReason": null
         }
       ]
     }
     ```
   - `blockReason` 枚举：`PENDING_PERMISSION` | `PENDING_QUESTIONS` | `USER_CANCELLED` | `NON_INTERACTIVE_ORIGIN` | `PENDING_STEER` | `RETRY_BUDGET_EXHAUSTED` | `UNSUPPORTED_STATE`。

2. **`POST /api/chat/shutdown`**（向后兼容现有调用，增强请求/响应）
   - 请求体（可选，兼容空 body 旧调用）：
     ```json
     {
       "shutdownId": "uuid",
       "intent": "quit" | "restart" | "update_install",
       "fromVersion": "2.5.1",
       "approvedGenerationKeys": [{ "sessionId": "...", "generationId": "..." }],
       "vetoedGenerationKeys": [{ "sessionId": "...", "generationId": "..." }],
       "allowAutoResume": false
     }
     ```
   - 执行顺序（**原子与顺序硬约束**）：
     1. 校验 Bearer token（或开发 loopback）；
     2. **幂等去重**：若同 `shutdownId` 已在执行或已完成，直接返回同一结果/等待同一 promise，不重复中断；
     3. **先停接**：置进程级 `acceptingNewWork = false`（`/api/chat` 与 `/api/chat/continue` 在入口返回 `503 SHUTDOWN_IN_PROGRESS`）；
     4. **持久化退出意图与用户选择（含否决）**：单事务写入 `shutdown_batches` 与 `shutdown_batch_items`；
        - 若写入失败：**立即置 `intentPersisted = false`**，严禁写任何 `session_continue_claims`，仍继续执行中断与停接（保证可退出），响应携带 `intentPersisted: false`；
     5. **逐代次中断与排空**：对停接前已登记的活跃代次调用 `registry.interrupt(sessionId)`（不写入 `user_cancel`），等待 `getPendingCollects` + `registry.waitForCompletion(sessionId)`（超时窗口默认 `4_000ms`，可配置）；
     6. **逐代次核验持久化证明并回写**：
        - 有完整证明且 `decision === 'approved'` 且 `intentPersisted === true` → `drain_status='drained_with_proof', has_durable_proof=1`；
        - 超时/无证明 → `drain_status='drain_timeout', has_durable_proof=0, decision='blocked_drain_timeout'`（**绝不修改** `stream_generations.commit_token` / `state` / `stop_intent`）。
   - 响应体：
     ```json
     {
       "shutdownId": "uuid",
       "drained": true,
       "intentPersisted": true,
       "interruptedSessionIds": ["..."],
       "results": [
         {
           "sessionId": "...",
           "generationId": "...",
           "decision": "approved",
           "drainStatus": "drained_with_proof",
           "hasDurableProof": true
         }
       ]
     }
     ```

3. **`POST /api/chat/resume-candidates/consume`**（或复用启动阶段内部调用）
   - 启动完成、DB 就绪与对账收敛后执行一次；
   - 读取最近未消费的 `shutdown_batches`（`status IN ('completed','degraded')` 且 `expires_at > now`）：
     - 若 `intent === 'update_install'` 且 `currentVersion === batch.from_version`：整批标记废弃（`version_unchanged`），不自动续跑；
     - 若 `global_auto_resume === 0`：跳过自动派发；
     - 仅对 `decision='approved' AND drain_status='drained_with_proof' AND has_durable_proof=1` 的条目，调用现有 `POST /api/chat/continue` 逻辑（必传 `expectedGenerationId`，`reason` 取 `update_restart` / `graceful_restart`）；
     - 每次成功消费后在事务中将批次置为 `consumed`（或通过 `session_continue_claims` 主键幂等去重），防止重启后二次触发。

### 5.3 Electron IPC 契约

在 `electron/preload.ts` 和 `src/types/electron.d.ts` 中最小扩展：
- `app:request-shutdown`：`{ intent: 'quit' | 'restart' | 'update_install'; source: string }` → 触发统一 `ShutdownCoordinator`；
- `shutdown:prompt`（main → renderer）：推送 `{ shutdownId, intent, fromVersion, candidates, defaultSelectSafe }`，打开双语确认对话框；
- `shutdown:respond`（renderer → main）：`{ shutdownId, action: 'confirm' | 'cancel', approvedKeys, vetoedKeys, allowAutoResume }`；
- `shutdown:notice`（main → renderer）：推送安全降级提示（如场景 B 意图写入失败、场景 A3 否决写入失败）。
- 所有新增用户可见文案必须同时写入 `src/i18n/zh.ts` 与 `src/i18n/en.ts`。
- 兼容保留 `updater:install` 和 `app:restart` IPC 名称，内部改为委托 `ShutdownCoordinator.requestShutdown(...)`。

---

## 6. 测试验收矩阵

| 编号 | 场景 | 验收要点 | 验证层级 |
|------|------|----------|----------|
| T1 | 单入口-更新安装 | 先停接 → 写意图 → 排空 → 停服 → `quitAndInstall` 恰好 1 次；不再提前置 `forceQuit=true` 跳过停服 | 单元 + 主进程集成 |
| T2 | 单入口-显式重启 | 有候选任务时默认勾选可取消；确认后走统一流程，`relaunch` 恰好 1 次；无候选时直接重启 | 单元 + 主进程集成 |
| T3 | 单入口-普通退出 / 托盘退出 | 均默认不勾选自动继续；托盘退出不再跳过 `/api/chat/shutdown` 和 `terminalManager.killAll()` | 单元 + 主进程集成 |
| T4 | 四入口并发：`before-quit` + `tray.quit` | 共享 `inFlightPromise`，`/api/chat/shutdown` 仅调用 1 次 | 单元（并发注入） |
| T5 | 四入口并发升级：`quit` → `restart` → `update_install` | 意图只升不降，最终仅执行 `quitAndInstall` 1 次，不重复 shutdown/relaunch；用户已否决任务不被升级重新勾上 | 单元（并发注入） |
| T6 | 关窗驻留不另起代次 | 点击关闭窗口隐藏到托盘，服务不中断、不写 `shutdown_batches`、不触发 shutdown、不另起代次；兼容 `tray-close-behavior.test.ts` | 单元 |
| T7 | 场景 A1：用户取消关闭 | 回到 `idle`，0 次 shutdown、0 次停接、无授权写入、任务继续运行 | 单元 + UI |
| T8 | 场景 A2：用户取消勾选部分/全部 | 被否决任务写入 `vetoed`，下次启动绝不自动续跑但手动「一键继续」可用；已勾选安全任务可自动续跑 | 集成 |
| T9 | 场景 A3：否决持久化失败 | 强制 DB 只读/抛错；fail-closed 零自动续跑授权，用户收到安全提示 | 集成（故障注入） |
| T10 | 场景 B：退出意图写入失败 | 模拟 `SQLITE_FULL`/`SQLITE_READONLY`；`intentPersisted=false`，不写任何 `session_continue_claims`，仍可安全退出并提示，下次启动按普通中断只留手动恢复 | 集成（故障注入） |
| T11 | 场景 C1+C2：部分代次排空超时 | 两个活跃代次中 A 正常落盘有 proof、B 超时；A 下次可受控续跑 1 次，B 严禁自动续跑且 `commit_token`/`state`/`stop_intent` 未被强改，下次呈现需确认中断态 | 集成（慢 collector 模拟） |
| T12 | 更新安装版本变化校验 | `intent='update_install'` 且启动版本等于 `from_version` → 整批废弃不自动续跑；版本升高 → 已授权且有 proof 的代次自动续跑 1 次 | 集成 |
| T13 | 安全红线回归 | `pendingPermission` / `pendingQuestions` / `user_cancel` / `cron` / `pending_steer` 永不进入自动勾选，强制传入也被服务端拒绝 | 单元 + 集成 |
| T14 | 现有测试兼容 | 同步更新 `src/__tests__/unit/hardware-acceleration-settings.test.ts` 中对 `app:restart` 实现形态的正则断言 | 单元 |

---

## 7. 分步实施计划（评审通过后执行）

1. **Step 1：DB 迁移与持久化原语**
   - 在 `src/lib/db/migrations.ts` 新增 `shutdown_batches` 与 `shutdown_batch_items`；
   - 新增 `src/lib/db/shutdown-batches.ts` 封装原子写入、否决/超时状态回写与版本校验查询。
2. **Step 2：服务端停接与 `/api/chat/shutdown` 增强**
   - 新增进程级停接闸门（在 `/api/chat` 与 `/api/chat/continue` 入口拦截 `503 SHUTDOWN_IN_PROGRESS`）；
   - 新增 `GET /api/chat/shutdown/candidates` 与升级 `POST /api/chat/shutdown`（幂等 `shutdownId`、先停接、先写意图、逐代次中断排空并核验持久化证明）；
   - 保持空 body 向后兼容。
3. **Step 3：Electron `ShutdownCoordinator` 与四入口收口**
   - 新增 `electron/shutdown-coordinator.ts`（状态机、单飞 `inFlightPromise`、意图优先级升级规则）；
   - 将 `updater:install`、`app:restart`、`before-quit`、`tray.quit` 全部委托到协调器；移除提前置 `forceQuit = true` 的旧逻辑。
4. **Step 4：渲染进程确认对话框、安全提示与双语 i18n**
   - 扩展 `preload.ts` / `electron.d.ts`；
   - 新增统一关闭确认对话框与场景 A3/B 安全提示（复用 Radix `AlertDialog` / `Checkbox`），接入 `UpdateButton` 与主进程 `shutdown:prompt`；
   - 补齐 `src/i18n/zh.ts` 与 `src/i18n/en.ts`。
5. **Step 5：启动消费与受控自动续跑**
   - 启动完成、DB 就绪与对账收敛后消费未过期 `shutdown_batches`（校验 `update_install` 版本变化 + 仅派发 `approved` & `drained_with_proof`）；
   - 复用 `POST /api/chat/continue` 与 P0 唯一领取契约。
6. **Step 6：测试矩阵补齐与 CI 验证**
   - 实现 T1–T14，更新 `hardware-acceleration-settings.test.ts`；跑定向测试、全量单测（`--test-force-exit`）、typecheck、lint 与品牌/配色检查。
