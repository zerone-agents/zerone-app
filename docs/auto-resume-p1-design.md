# P1 设计方案：统一关闭流程与受控重启（#310 follow-up）

> 基线：`origin/main` `4ce01d8`（已含 P0 PR #311 与 SDK 4.3.0）
> 关联 Issue：`zerone-agents/zerone-app#310`（P0 合并已自动关闭 #310，后续 P1 PR 将显式关联 #310）
> 评审目标：回应 `@小 C#7534` 首轮评审要求（`/Zerone#8641/Development/#1#414`）
> 当前范围：**仅设计文档**，不含实现代码；不改写 P0 `stream_generations` 四态与 `session_continue_claims` 唯一领取契约。
>
> **2026-12-30 CEO 策略更新**（`/Zerone#8641/Development/#3#386`）：普通退出、显式重启、更新安装、托盘退出**均不弹退出确认界面、不等待确认**；默认批准所有符合资格的安全任务，重开后在后台静默自动续跑。`ShutdownPromptBroker` / `ShutdownConfirmDialog` 代码保留为手动能力，但不再参与退出链路；下文 `awaiting_confirmation` 阶段在退出链路中由 `decideAutomaticShutdown` 立即决策替换。账号归属在取候选前固定，并在提交前复验（`decideAutomaticShutdownForAccount`）；每个 `shutdownId` 只冻结一次授权快照，退出动作升级（`quit→restart` / `quit→update_install`）绝不重新决策、重新开启自动续跑或换用新账号：账号缺失或 A→B 变化时整次退出保持无授权静默排空（`allowAutoResume=false`、`approvedKeys=[]`、`accountKey=null`）。安全红线不变：主动停止/取消/已否决、uncertain、pendingPermission/pendingQuestions 等仍不自动续跑，资格校验与不重复派发约束不变。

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
- `src/lib/db/migrations.ts` 与 `src/lib/session-store/schema.ts` 中 P0 已落库的表与字段：
  - `stream_generations`：保留真实四态 `state IN ('running', 'terminal-awaiting-persist', 'persisted-awaiting-reconciliation', 'reconciled')`（**无 `active` 态**）。独立元数据列已存在：`origin_kind`、`stop_intent`、`business_outcome`、`continuable`、`chain_id`、`auto_continue_used`、`last_activity_at`、`bound_*`、`stream_end_evidence`、`holder_lock_id`、`bound_branch_id`、`pending_steer`。
  - **重要核对（`stream-generations.ts:431-435` vs `sdk_generation_control`）**：封存标志在独立表 **`sdk_generation_control(app_session_id, generation_id, sealed)`** 中，不在 `stream_generations` 上。正常交接（`commitGenerationReferences`）会将 `stream_generations` 置为 `state='persisted-awaiting-reconciliation'`、`continuable=0` 且不设 `interrupted_at`；反过来未提交代次也可能同时出现 `interrupted_at IS NOT NULL` 与 `continuable=1`。因此**不得**仅凭 `interrupted_at` / `continuable` / `commit_token` 判断是否具备可恢复证明，必须按代次联合核实 `sdk_generation_control.sealed`、尾写收据、原始用户输入与分支身份（见 §3.1）。
  - `session_continue_claims`：主键 `(session_id, parent_generation_id)`，已含 `chain_id`、`owner_prompt_id`、`reason`（`'manual'|'update_restart'|'graceful_restart'|'crash_recovery'`）、`from_version`、`armed_at`、`expires_at`、`status`（`'pending'|'claimed'|'dispatched'|'completed'|'expired'|'rejected'|'uncertain'`）、`child_generation_id`、`reject_reason`、`dispatched_at`、`dispatch_attempts`、`owner`、`dispatcher`、`preparation_id`。
  - `session_continue_preparations`、`session_pending_steers`、`session_continue_stop_failures`、`session_input_recovery`。
- `src/app/api/chat/route.ts:181-205,248` 与 `src/app/api/chat/continue/route.ts`：
  - `/api/chat` 在入口检查之后仍经过 `resolveSkillSnapshot`、`buildCliToolsContext` 等多次 `await`，直到第 248 行 `registry.register(...)` 才真正写入 `stream_generations`；
  - `/api/chat/continue` 同样存在准备（`beginPreparation`）、领取/抢占（claim CAS）与派发（dispatch / `registry.register`）的晚登记路径；
  - 因此**仅在 HTTP 入口停接不够**，必须覆盖准备、领取、派发全链路并在真正登记事务前（point of effect）重验停接门控（见 §5.2）。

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
3. **`persisting_intent`**：先开启服务端**全链路停接门控**（覆盖准备、领取、派发，且在真正登记 `generation` / `claim` 的事务前重验），再在一个 SQLite 事务中原子写入本次退出批次意图与用户勾选/否决决定（含 `shutdownId`、`intent`、`fromVersion`、精确三元组 `(processId, sessionId, generationId)` 的 `approved` / `vetoed`；**弹窗确认后新增或替换的代次绝不继承本批授权**）。
4. **`draining`**：仅对停接拍快照时精确固定的 `(processId, sessionId, generationId)` 集合逐代次发送中断信号（非 `user_cancel`，保持 `stop_intent='none'`，除非该代次本身已有 `user_cancel`），等待其 collector 落盘并按 §3.1 逐代次核验持久化证明；记录 `drained_with_proof` / `drain_timeout` / `already_user_cancelled` / `persist_failed` / `ineligible_after_verify`。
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
      - `restart` → `update_install` 或 `quit` → `restart`/`update_install`：**批次默认未激活（`activated = 0`），仅当最终退出动作（含 `intent` 与 `from_version`）冻结并一致落库且完成排空核验后才置 `activated = 1`**。若改写 `shutdown_batches.intent='update_install'` 失败，**天然保持 `activated = 0`**（并尽力记 `status='failed_persist', global_auto_resume=0`），**不依赖“写失败后再写废止”**，绝不允许旧 `restart` 在同版本重开时绕过 `update_install` 的版本变化校验；
      - **原退出批次未授权的任务绝不因意图升级被自动补授权**；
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
| **A. 用户否决** | **A2. 取消勾选部分/全部任务后确认退出** | 对**取消勾选的任务**：严禁写入自动续跑授权；严禁生成 `status='pending'` 的 `session_continue_claims`；严禁下次启动自动派发 | 正常推进停接、持久化意图、排空、停服、退出；对仍被勾选且符合安全条件的任务保留自动续跑授权 | 在同一 SQLite 事务中写入：`shutdown_batches` 记录本次选择；对取消勾选的任务显式写 `user_decision='vetoed'`（**与 `drain_status` 分字段存储，后续排空超时绝不得覆盖 `vetoed`**），若已存在旧 `pending` claim 则条件 CAS 置 `status='rejected', reject_reason='user_vetoed'` | 被否决任务**绝不自动续跑**；UI 展示中断提示 + 保留**手动「一键继续」**入口（即使旧 claim 占着 `(session_id, parent_generation_id)` 唯一键，手动继续仍可用且不被否决记录锁死） |
| **A. 用户否决** | **A3. 否决结果持久化失败**（用户取消勾选后，写入否决记录报 I/O / 锁超时 / 磁盘满） | **立即停止自动续跑授权**（**fail-closed**：绝不允许「未写入否决就当成默认勾选」）；禁止为该批次任何任务生成/保留 `pending` 自动续跑 claim；**此时尚未开始中断** | 若用户仍在对话框，提示「无法保存选择，退出后不会自动继续」并允许「取消退出（恢复接单、**零中断**）」或「仍要退出（不自动续跑）」；已无交互时按**全批次不自动续跑**继续中断与停服退出 | 不写任何自动授权；尽力记录主进程诊断日志与本地无敏感路径的 marker 文件（即使 marker 也失败，因 DB 无激活的紧邻批次授权，默认不自动续跑） | **所有任务均不自动续跑**；按普通中断处理，仅保留手动「一键继续」 |
| **B. 退出意图写入失败** | DB 不可写 / SQLite `SQLITE_FULL` / `SQLITE_READONLY` / `SQLITE_BUSY` 超时 / 磁盘满 | **严禁默许自动续跑**；停止写入任何 `session_continue_claims`；停止在无持久化意图时承诺「重启后将自动继续」；**在用户做出取消/继续选择前，严禁提前开始中断活跃代次** | 若仍在可交互阶段，先提示「无法保存重启继续意图（如磁盘空间不足或数据库只读）」，由用户选择：① **取消退出** → 恢复 `shutdownGate='open'`、回到 `idle`（**断言零中断**）；② **继续退出（不自动续跑）** → 再进入 `draining` 执行中断排空与停服。若已无交互，则按无授权直接进入 `draining` 与停服 | 不写激活授权；若曾写入草稿行则标为 `status='failed_persist', global_auto_resume=0`；**下次启动只认紧邻本次启动的最新批次，本轮写失败绝不回捞历史未消费旧授权** | 启动时紧邻最新批次无有效授权 → **按无授权/普通中断处理**；绝不自动派发；UI 仅展示中断状态与手动「一键继续」入口 |
| **C. 部分代次排空超时** | **C1. 超时窗口内已排空且逐项持久化证明完整的代次** | 若该代次实际已完成（`business_outcome='completed'` 或已有最终回答），禁止再自动续跑；若已存在 `stop_intent='user_cancel'` 或 `pendingPermission`/`pendingQuestions`，禁止自动续跑 | 标记该代次在本批次中为 `drained_with_proof`；继续收尾其他代次与停服 | 按 **§3.1 逐项核验通过**（即使正常交接导致 `continuable=0` 或 `interrupted_at IS NULL`，只要符合首包前干净中断语义也可通过）且 `user_decision='approved'`，才保留待续跑资格 | 下次启动在授权有效（未过期、紧邻最新批次、更新安装满足版本变化、整链预算未耗尽）前提下，**仅这些代次**可由可信内部入口受控自动续跑 1 次 |
| **C. 部分代次排空超时** | **C2. 超时未排空 / 未封存 / 尾写未决 / 超时后迟到完成的代次** | **严禁自动续跑**；**严禁强行写入 `sdk_generation_control.sealed=1` / `commit_token` 或伪造持久化证明**；**严禁覆盖 `stop_intent` 或 `user_decision='vetoed'`**；**严禁假设缺失结果的 tool call 已成功**；超时后迟到完成的代次**不得反向解锁**本批次自动续跑 | 停止等待该代次并继续 `stopping_services`（`killServer` 兜底终止进程，避免桌面应用永久卡死）；在诊断日志和批次结果中记为 `drain_timeout` | 尽力仅更新独立排空字段 `drain_status='drain_timeout'`、`has_durable_proof=0`（条件 `WHERE drain_status='pending'`，**绝不覆盖 `user_decision`**，若原为 `vetoed` 仍保持 `vetoed`）；若有 `pending` claim 则条件 CAS 置 `status='uncertain', reject_reason='drain_timeout'`；**不修改** `stream_generations` 或 `sdk_generation_control.sealed` | 下次启动先由现有对账逻辑收敛遗留 `running`/`terminal-awaiting-persist` 代次；UI 明确标注「退出时未完成保存 / 结果需确认」，**不自动续跑**；仅提供手动检查与「一键继续」（缺失结果的 tool call 按 P0 规则补「执行中断、结果未知、勿假设成功」占位） |

### 3.1 排空持久化证明核验清单（逐代次，对齐 `4ce01d8`）

由于 `stream-generations.ts:431-435` 中正常交接会置 `continuable=0` 且不设 `interrupted_at`，而未提交代次也可能有 `interrupted_at` 与 `continuable=1`，**本方案严禁再以单一 `interrupted_at` / `continuable` / `commit_token` 作为证明条件**。对每个 `(processId, sessionId, generationId)` 必须逐项核实以下条件（对齐 `continuation-guards.ts:325-395` 与 `session-store/generation.ts:237-266`）：

1. **无活跃生产者与租约**：`sdk_generation_producers` 中该 `(sessionId, generationId)` 无 `ended=0`，且 `sdk_root_leases` 无未过期租约；
2. **已封存**：`sdk_generation_control.sealed = 1`（`app_session_id=sessionId, generation_id=generationId`）；未封存一律 `PARENT_UNSEALED_MANUAL_REQUIRED`，禁止自动续跑；
3. **尾写收据完整（按 `hasDurableHandoff` 分支核验，对齐 `generation.ts:250-255,304-305`）**：
   - `sdk_operation_journal` 中不存在 `state='prepared'` 或缺失 `sdk_operation_receipts.commit_seq` 的操作；
   - **未交接前**（`hasDurableHandoff = false`）：按 `generation.ts:250-255` 逐条核验 `sdk_generation_operations` 对应的 `sdk_operation_receipts.status='committed'`、`fingerprint` 一致且 **`prepared_json IS NOT NULL`**；
   - **已交接后**（`hasDurableHandoff = true`）：`handoffGeneration`（`generation.ts:304-305`）已将 `prepared_json` 置空并标 `state='handed-off'`，此时改核 `sdk_generation_records` 持久记录与 `sdk_operation_receipts` 提交收据，**不得再要求 `prepared_json IS NOT NULL`**；
4. **原始用户输入持久化与分支身份一致**：`resolveOwnerPromptProof` 在当前有效分支上找到原始接受的 `session_input_receipts`（`role='user'`）；`stream_generations.bound_branch_id` 等于当前 `sdk_sessions.current_branch_id`；且当前分支最后一条真实用户指令仍属于该 `owner_prompt_id`（纯 `tool_result` 不算新指令）；
5. **正向确认已中断并明确排除 `running`**：必须正向确认该代次已停止/中断（`business_outcome = 'interrupted'`，或已落盘且满足首包前干净中断语义）；**明确排除** `business_outcome = 'running'` / `'completed'` / `'failed'`、`stop_intent != 'none'`、存在最终回答（`hasFinalAnswer = true`）、失败/阻塞工具证据、`pendingPermission` / `pendingQuestions` / 未决 `pending_steer`；
6. **首包前正常排空（clean interrupted）兼容**：即使因正常交接置 `continuable = 0` 且未设 `interrupted_at`，只要同时满足以上 1–5 项且无 assistant 正文/最终回答、无失败/取消/阻塞证据（`isCleanInterruptedManualResume` 语义），判定为 `drained_with_proof`；
7. **超时后迟到完成保护**：若该代次在排空超时窗口结束时已被写入 `drain_status='drain_timeout'` / `decision='blocked_drain_timeout'`，即便随后在 `killServer` 前迟到落盘或完成，也不得将本批次条目改回 `approved` / `drained_with_proof`（单向收敛）。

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
- **P1（本方案）**：收口 4 个退出/重启入口为统一可重入关闭状态机；实现全链路停接、退出意图与否决持久化、逐代次排空证明核验、更新安装版本变化校验、以及下次启动时通过**可信内部入口** `continueGenerationInternal(...)`（而非普通 HTTP 伪造 `reason`）对紧邻最新批次中已获授权且满足全部安全条件的代次发起受控自动续跑（`reason` 为 `'update_restart'` 或 `'graceful_restart'`，并原子扣减整链唯一一次预算 `MAX_AUTO_RETRIES = 1` 传给子代）。
- **P2（后续阶段，不在本方案实现）**：异常崩溃 / 强杀自动续跑（并入 `locks.ts` 30s 对账、失主分类、与 P1 共享整条任务链预算 `MAX_AUTO_RETRIES = 1`）。P1 **不启用** `'crash_recovery'` 自动派发，但保留 `chain_id` 与 `auto_continue_used` 记账，确保未来 P2 不会与 P1 各自送出一次重试。

---

## 5. 表结构、API 与 IPC 契约

### 5.1 新增 SQLite 表（最小增量，不改动 P0 表结构语义）

```sql
-- 相邻启动凭据表：每次进程启动初始化 DB 后立即原子轮换（单行 id=1）
CREATE TABLE IF NOT EXISTS app_boot_state (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  current_boot_id TEXT NOT NULL,
  prev_boot_id TEXT,
  started_at INTEGER NOT NULL
);

-- 退出/重启批次表：持久化单次关闭的意图、序列、相邻 boot_id、激活标志与最终结果
CREATE TABLE IF NOT EXISTS shutdown_batches (
  batch_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  shutdown_id TEXT NOT NULL UNIQUE,
  boot_id TEXT NOT NULL,
  intent TEXT NOT NULL CHECK(intent IN ('quit','restart','update_install')),
  source TEXT NOT NULL,
  from_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('intent_persisted','draining','completed','degraded','failed_persist','aborted','consumed')),
  activated INTEGER NOT NULL DEFAULT 0 CHECK(activated IN (0, 1)),
  global_auto_resume INTEGER NOT NULL DEFAULT 0 CHECK(global_auto_resume IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 批次内逐任务决策、排空证明与逐项消费表（否决与排空严格分字段存储）
CREATE TABLE IF NOT EXISTS shutdown_batch_items (
  shutdown_id TEXT NOT NULL REFERENCES shutdown_batches(shutdown_id) ON DELETE CASCADE,
  process_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  generation_id TEXT NOT NULL,
  user_decision TEXT NOT NULL CHECK(user_decision IN ('approved','vetoed','ineligible','unconfirmed_after_prompt')),
  drain_status TEXT NOT NULL CHECK(drain_status IN ('pending','drained_with_proof','already_user_cancelled','drain_timeout','persist_failed','ineligible_after_verify')),
  has_durable_proof INTEGER NOT NULL DEFAULT 0,
  proof_detail_json TEXT,
  consume_status TEXT NOT NULL DEFAULT 'pending' CHECK(consume_status IN ('pending','consumed','skipped_vetoed','skipped_drain_timeout','skipped_version_unchanged','skipped_budget_exhausted','skipped_ineligible','failed')),
  consumed_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(shutdown_id, process_id, session_id, generation_id)
);
CREATE INDEX IF NOT EXISTS idx_shutdown_batch_items_session ON shutdown_batch_items(session_id, generation_id);
```

> **字段职责分离与相邻启动凭据约束**：
> - **相邻启动凭据**：每次启动即原子轮换 `app_boot_state`（`prev_boot_id = current_boot_id; current_boot_id = randomUUID()`）。若 A 留有效批次 → B 启动轮换 `prev_boot_id=A, current_boot_id=B`，B 未消费且退出写失败无新行 → C 启动轮换 `prev_boot_id=B, current_boot_id=C`，C 校验 `batch.boot_id === prev_boot_id` 不匹配（`A !== B`），**绝不捞到 A**；`prev_boot_id` 缺失亦一律禁续；
> - **默认未激活**：`shutdown_batches.activated` 默认 `0`，仅在最终动作冻结落库并完成排空核验后才置 `1`；绝不依赖“写失败后再写废止”；
> - **`user_decision` / `drain_status` / `consume_status` 三列分存**：排空超时严禁覆盖 `user_decision='vetoed'`；混合批中写入 `vetoed` / `ineligible` / `unconfirmed_after_prompt` 或 `drain_timeout` / `ineligible_after_verify` 时，**同步将 `consume_status` 置为对应的 `skipped_*`**，不永久留在 `pending`；
> - `shutdown_batches.status` 的 `CHECK` 约束显式包含 `'failed_persist'` 与 `'consumed'`，与状态流转一一对应。

> **为什么需要独立表而不是只靠 `session_continue_claims`**：
> 1. 排空前需要持久化**用户否决**与**退出意图**；此时目标代次尚未中断完成，若直接写 `pending` claim 会在中途崩溃时产生歧义；
> 2. 场景 A2/A3/B/C2 需要清晰审计「为何没自动续跑」（`vetoed` / `blocked_intent_failed` / `blocked_drain_timeout`），同时不污染 P0 `session_continue_claims` 的 `PRIMARY KEY (session_id, parent_generation_id)`（用户下次仍可发起手动 `POST /api/chat/continue`）。

### 5.2 服务端 API 契约

1. **`GET /api/chat/shutdown/candidates`**（内部 loopback + `Authorization: Bearer ${ZERONE_CRON_SHUTDOWN_TOKEN}`）
   - 返回当前活跃或**已终态但 collector 尚未收尾**的会话代次快照（均带精确 `processId`），供确认对话框展示：
     ```json
     {
       "processId": "pid:instanceId",
       "candidates": [
         {
           "processId": "pid:instanceId",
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
       "approvedGenerationKeys": [{ "processId": "pid:instanceId", "sessionId": "...", "generationId": "..." }],
       "vetoedGenerationKeys": [{ "processId": "pid:instanceId", "sessionId": "...", "generationId": "..." }],
       "allowAutoResume": false
     }
     ```
   - 执行顺序（**原子与顺序硬约束：选择先于中断**）：
     1. 校验 Bearer token（或开发 loopback）；
     2. **按 `shutdownId` 互斥状态机与终态缓存（修复 `awaiting_choice` 复用反例）**：
        - 服务端为每个 `shutdownId` 维护内存状态：`preparing` → `awaiting_choice` →（互斥二选一）→ `aborted`（终态）或 `proceeding`（单飞排空 `drainPromise`）→ `completed`（终态）；
        - **仅缓存终态**（`aborted` / `completed`），**绝不**将中间态 `awaiting_choice`（`requiresUserChoice: true`）作为永久幂等结果缓存；
        - **`awaiting_choice → aborted`**：用户取消退出。互斥胜出后恢复 `shutdownGate='open'`、回到 `idle` 并缓存终态 `aborted`；**一旦 `abort` 胜出，迟到的 `proceed` 请求必须被拒绝（`409 SHUTDOWN_ABORTED`），绝不得再触发中断**；
        - **`awaiting_choice → proceeding`**：用户选择「继续退出（不自动续跑）」（携带 `proceedWithoutAutoResume: true`）。互斥胜出后立即创建唯一 `drainPromise` 进入不可逆 `draining`；**重复 `proceed` 请求复用同一 `drainPromise`（只排空一次）**，迟到 `abort` 被拒绝（`409 SHUTDOWN_ALREADY_DRAINING`）。
     3. **全链路停接门控（准备 / 领取 / 派发 + point-of-effect 重验）**：
        - 置进程级 `shutdownGate = { state: 'preparing_shutdown', shutdownId, processId }`（在真正开始中断前若用户因意图写入失败而取消退出，可安全恢复回 `'open'`）；一旦进入 `draining` 则不可逆；
        - **`/api/chat` 晚登记覆盖**（针对 `chat/route.ts:181-205` 的 `await` 窗口）：不仅在入口返回 `503 SHUTDOWN_IN_PROGRESS`，还在每次异步准备完成之后、以及 `StreamGenerationStore.registerStreamGeneration` 写库事务**内/紧邻事务前**重验门控；已停接则回滚暂存附件并拒绝登记，**绝不漏出新代次**；
        - **`/api/chat/continue` 晚登记覆盖与收尾策略**：在入口、`beginPreparation`、领取/抢占 `session_continue_claims` CAS 事务前、以及 `registry.register` 启动子代次与派发 outbound 前重验门控；
          - **尚未领取/未标 `dispatched`**：直接返回 `503 SHUTDOWN_IN_PROGRESS`，不留孤儿 claim；
          - **已领取（`claimed`）或已标 `dispatched` 后撞上停接**：进入不可分区间收尾——**绝不能只回 `503` 留孤儿**。未启动 SDK 前须在锁内释放/回滚为 `rejected`（`reject_reason='shutdown_before_start'`）并收敛未启动子代；若子代已登记进 `StreamRegistry` 或已发出 outbound，则纳入本轮排空快照按 `draining` 等待收尾；
     4. **精确固定快照与交集授权（含已终态未收尾 collector）**：
        - 停接生效后读取本进程精确三元组集合 `snapshot = [(processId, sessionId, generationId)]`，**同时包含**：活跃流代次 **+** **已终态但 collector promise 尚未收尾**的代次（均按 `(processId, sessionId, generationId)` 唯一标识，不按裸 `sessionId`）；
        - 仅对**同时出现在弹窗确认 `approvedGenerationKeys` 与 `snapshot` 中**的三元组写入 `user_decision='approved'`；
        - 对弹窗确认时明确取消勾选的三元组写入 `user_decision='vetoed'`；
        - 对弹窗确认后**新增或替换**的代次（新的 `generationId` 未出现在确认列表），写入 `user_decision='unconfirmed_after_prompt'`（**绝不继承本批授权**，但仍纳入本次排空/中断以安全退出）；
     5. **持久化退出意图与用户选择（先于中断，默认 `activated=0`）**：单事务写入 `shutdown_batches`（携带 `boot_id = current_boot_id`、`activated = 0`）与 `shutdown_batch_items`（对 `vetoed` / `ineligible` / `unconfirmed_after_prompt` 同步写 `consume_status='skipped_vetoed'` / `'skipped_ineligible'`，不留 `pending`）；
        - **若写入失败且未明确带 `proceedWithoutAutoResume: true`**：此时**尚未执行任何中断**！将当前 `shutdownId` 状态置为 `awaiting_choice`（不缓存为终态），返回 `{ intentPersisted: false, requiresUserChoice: true, interruptedSessionIds: [] }`，由主进程弹窗让用户二选一：
          - 选「取消退出」→ 调用 `POST /api/chat/shutdown/abort` 触发 `awaiting_choice → aborted` 互斥转换，恢复 `shutdownGate='open'`，**断言零中断**且后续迟到请求不得再中断；
          - 选「继续退出（不自动续跑）」→ 带 `proceedWithoutAutoResume: true` 触发 `awaiting_choice → proceeding` 互斥转换，单飞进入不可逆 `draining`（重复 `proceed` 只排空一次）；
        - **若已进入 `draining` 后升级 `intent`（如 `restart` → `update_install`）写回失败**：由于批次默认 `activated = 0`，此时**保持未激活**（并尽力标 `status='failed_persist', global_auto_resume=0`），不依赖“写失败后再写废止”，严禁保留旧 `restart` 绕过版本变化校验；
     6. **逐代次中断与排空（不可逆 `draining` 阶段，按 `generationId` 绑定 collector）**：仅对 `snapshot` 中精确固定的 `(processId, sessionId, generationId)` 调用代次级 `registry.interruptGeneration(sessionId, generationId)`（不写入 `user_cancel`）。`pending-collects.ts` 改为**按 `(sessionId, generationId)` 绑定 promise**（`getPendingCollect(sessionId, generationId)`），禁止用会合等同会话全部代次的 `getPendingCollect(sessionId)` 导致一个旧代次拖慢/混淆其他代次排空；并行等待该代次的 collector promise 与 `registry.waitForCompletion(sessionId, generationId)`（超时窗口默认 `4_000ms`，可配置）；
     7. **按 §3.1 逐代次核验持久化证明并单向回写（不覆盖 `user_decision`，同步置 `skipped_*`）**：
        - 通过 §3.1 全部检查且 `user_decision === 'approved'` 且 `intentPersisted === true` → `drain_status='drained_with_proof', has_durable_proof=1`；
        - 超时/未封存/尾写未决/原输入或分支缺失 → 条件更新 `WHERE drain_status = 'pending'` 仅改写 `drain_status`（`drain_timeout` / `ineligible_after_verify`）、`has_durable_proof=0`，**同时将 `consume_status` 置为 `skipped_drain_timeout` / `skipped_ineligible`**（不永久留在 `pending`），**严禁覆盖 `user_decision`（如 `vetoed` 必须保持 `vetoed`）**；
        - 全部排空核验完成且最终动作已冻结落库后，单向将批次置为 `activated = 1`（`status IN ('completed','degraded')`），并将终态响应写入 `shutdownId` 缓存。
   - 响应体：
     ```json
     {
       "shutdownId": "uuid",
       "processId": "pid:instanceId",
       "drained": true,
       "intentPersisted": true,
       "requiresUserChoice": false,
       "interruptedSessionIds": ["..."],
       "results": [
         {
           "processId": "pid:instanceId",
           "sessionId": "...",
           "generationId": "...",
           "userDecision": "approved",
           "drainStatus": "drained_with_proof",
           "hasDurableProof": true
         }
       ]
     }
     ```

3. **可信内部自动续跑入口 `continueGenerationInternal(...)`（非普通 HTTP `POST /api/chat/continue`）**
   - 针对 `src/app/api/chat/continue/route.ts:256,1619` 当前写死 `reason: 'manual'` 的现状：**严禁通过普通 HTTP 传入 `reason` 伪造自动续跑**；普通 `POST /api/chat/continue` 继续固定服务于手动「一键继续」（`reason='manual'`）。
   - 启动完成、DB 就绪与对账收敛后，仅由进程内启动消费者调用可信内部函数 `continueGenerationInternal({ shutdownId, processId, sessionId, expectedGenerationId, reason })`（`reason` 仅限 `'update_restart' | 'graceful_restart'`）：
     1. **只认相邻启动且已激活的批次**：读取 `app_boot_state.prev_boot_id`（启动初始化即已完成轮换）；若 `prev_boot_id` 缺失，**一律禁续**。查询最新批次 `SELECT * FROM shutdown_batches ORDER BY batch_seq DESC LIMIT 1`，且**必须同时满足**：
        - `batch.boot_id === prev_boot_id`（相邻启动凭据严格匹配，A→B写失败无新行→C 场景下绝不捞到 A）；
        - `batch.activated === 1` 且 `batch.global_auto_resume === 1`（领取事务内显式 SQL 校验，绝不依赖“写失败后再写废止”）；
        - `batch.expires_at > now` 且 `batch.status IN ('completed','degraded')`；
     2. **版本变化校验**：若 `batch.intent === 'update_install'` 且 `currentVersion === batch.from_version`，将该批次各 pending 项标为 `consume_status='skipped_version_unchanged'`，批次收敛为 `'consumed'`，不自动续跑；
     3. **复验账号、服务就绪、代次与安全条件**：确认当前登录账号与任务原账号一致、服务已就绪、`expectedGenerationId` 仍为最新有效代次且满足 §3.1/§4.2 全部安全红线；
     4. **原子领取 + 扣减整链唯一一次预算（`MAX_AUTO_RETRIES = 1`）**：
        - 在单一 SQLite 事务中再次显式校验 `batch.boot_id = ? AND batch.activated = 1 AND batch.global_auto_resume = 1` 及整条 `chain_id` 不存在 `auto_continue_used >= 1`（`SELECT MAX(auto_continue_used) FROM stream_generations WHERE chain_id=?`）；
        - 条件 CAS 领取 `(session_id, parent_generation_id)` 的 `session_continue_claims`（写入真实 `reason`），**同时置父代 `auto_continue_used = 1` 并将 `auto_continue_used = 1` 传递给子代 `stream_generations`**（`ContinueClaimStore` 创建子代时继承已扣减值，确保 P1 与未来 P2 不会各自送出一次）；
        - **防重放**：双启动实例并发或与用户手动「一键继续」竞争时，同一 `(session_id, parent_generation_id)` 仅一个胜出者获得派发权，败者不启动第二流；
     5. **逐项消费**：对批次内每条 `user_decision='approved' AND drain_status='drained_with_proof' AND has_durable_proof=1 AND consume_status='pending'` 项独立执行并单向更新 `consume_status`（`'consumed'` / `'skipped_*'` / `'failed'`）与 `consumed_at`；混合批中的否决项与超时项已在写入/排空阶段置为 `skipped_*`，不会永久留在 `pending`；**首项成功或失败绝不吞掉后续项**；全部条目离开 `'pending'` 后，再将 `shutdown_batches.status` 更新为 `'consumed'`。
   - **手动「一键继续」兼容性（严禁统一重开，对齐 `continue-claims.ts:322-327`）**：由于 `rejectClaimForStoppedPreparation(..., { includeDispatched: true })` 在已派发后停止时也会将 claim 转为 `status='rejected'`，**严禁对所有 `rejected` / `expired` / `uncertain` 统一重开**：
     - **仅**当同时满足以下条件时，允许在会话锁内通过条件 CAS 转给用户手动「一键继续」：**可证明从未派发**（`dispatched_at IS NULL` 且 `dispatch_attempts = 0` 且无已发出副作用）、**无停止意图**（`stop_intent = 'none'` 且 `reject_reason NOT IN ('user_cancel','stop_requested','stop_intent_persist_failed')`）；
     - **已派发、有副作用或结果不确定**（含 `dispatched_at IS NOT NULL` / `dispatch_attempts > 0` / `status = 'uncertain'` / 已停止的 `rejected`）的占位：**一律保留原结果待人工核验**，绝不自动放行或静默重开。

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
| T11 | 场景 C1+C2：部分代次排空超时 | 两个活跃代次中 A 正常落盘且通过 §3.1 全部核验、B 超时；A 下次可受控续跑 1 次，B 严禁自动续跑且 `commit_token`/`state`/`stop_intent`/`sealed` 未被强改，下次呈现需确认中断态 | 集成（慢 collector 模拟） |
| T12 | 排空证明正例：首包前正常排空 & `hasDurableHandoff` 分支 | 分别覆盖：未交接前校验 `prepared_json` + receipt；已交接后 `prepared_json=NULL` 改核 `sdk_generation_records` + receipt；正向确认已中断并排除 `running`；首包前正常交接（`continuable=0`、`interrupted_at IS NULL`）且 `sealed=1`、原输入与分支一致 → `drained_with_proof` | 集成 |
| T13 | 排空证明反例矩阵 | 逐项覆盖：**未封存**（`sealed=0`）、**尾写未决**（`prepared` 或无 `commit_seq`）、**`running` 未中断**、**已完成**（`business_outcome='completed'` 或已有最终回答）、**超时后迟到完成**（记为 `drain_timeout` 后才落盘/完成）→ 全部禁止自动续跑且单向收敛不反向解锁 | 集成（故障/时序注入） |
| T14 | 停接门控：过闸暂停 → 停接拍快照 → 再放行 & 已领取/`dispatched` 收尾 | 分别在 `/api/chat` `await` 窗口与 `/api/chat/continue` 晚登记路径暂停 → 触发停接拍快照 → 放行 → 断言登记前重验拦截 `503`、零新代次泄漏；对已 `claimed` 未启动者须回滚释放不得留孤儿，对已 `dispatched` 子代纳入排空等待；验证 `getPendingCollect(sessionId, generationId)` 按代次独立等待 | 集成（barrier 暂停注入） |
| T15 | 弹窗确认后新增或替换任务项 | 确认时仅授权 `(process, session, G1)`；确认后与停接快照前，新启动 `G2`（同会话替换或新会话新增）→ 按精确三元组比对，`G2` 记为 `unconfirmed_after_prompt`，绝不继承本批授权但仍被安全中断排空 | 集成 |
| T16 | 更新安装版本变化校验 | `intent='update_install'` 且启动版本等于 `from_version` → 整批标 `skipped_version_unchanged` 不自动续跑；版本升高 → 已授权且有 proof 的代次自动续跑 1 次 | 集成 |
| T17 | 动作升级失败 & 相邻 `boot_id` 凭据 & 激活时机 | `restart` 授权后升级 `update_install` 且改写失败 → 默认 `activated=0` 天然不激活，同版本重开绝不绕过验版；A 留有效批次 → B 启动轮换 `boot_id` 且退出写失败无新行 → C 启动因 `batch.boot_id !== C.prev_boot_id` 绝不捞到 A；领取事务显式校验 `global_auto_resume=1` | 集成（故障注入） |
| T18 | `awaiting_choice` 互斥转换 & `skipped` & 手动继续边界 | `awaiting_choice` 不缓存中间态：`abort` 胜出后零中断且拒迟到 `proceed`（409）；`proceed` 胜出后重复 `proceed` 只排空一次且拒迟到 `abort`（409）；混合批中 `vetoed` 与 `drain_timeout` 同步置 `skipped_*`；旧 claim 占唯一键时**仅可证未派发/无副作用/无停止**的占位可锁内 CAS 给手动继续，已派发或 `uncertain`/已停止 `rejected` 保留原结果待核验 | 集成（并发注入） |
| T19 | 可信内部入口 & 整链预算 & 双启动竞争 & 逐项消费 | 普通 HTTP 传 `reason` 无法伪造自动续跑；`continueGenerationInternal` 复验账号/就绪/代次并原子扣减整链 `auto_continue_used=1` 传给子代；双启动并发及与手动继续竞争最多派发 1 次；两项均 `approved` 时首项成功不吞掉后项，逐项落 `consumed` 后批次才收敛 `consumed` | 集成（并发注入） |
| T20 | 安全红线回归 | `pendingPermission` / `pendingQuestions` / `user_cancel` / `cron` / `pending_steer` / 分支变更永不进入自动勾选，强制传入也被服务端拒绝 | 单元 + 集成 |
| T21 | 现有测试兼容 | 同步更新 `src/__tests__/unit/hardware-acceleration-settings.test.ts` 中对 `app:restart` 实现形态的正则断言 | 单元 |

---

## 7. 分步实施计划（评审通过后执行）

1. **Step 1：DB 迁移与持久化原语**
   - 在 `src/lib/db/migrations.ts` 新增 `shutdown_batches` 与 `shutdown_batch_items`；
   - 新增 `src/lib/db/shutdown-batches.ts` 封装原子写入、否决/超时状态回写与版本校验查询。
2. **Step 2：服务端全链路停接与 `/api/chat/shutdown` 增强**
   - 新增进程级 `shutdownGate`（覆盖准备、领取、派发，并在 `StreamGenerationStore.registerStreamGeneration` 与 `ContinueClaimStore` CAS / 派发事务前 point-of-effect 重验拦截 `503 SHUTDOWN_IN_PROGRESS`）；
   - 在 `StreamRegistry` 支持按 `(sessionId, generationId)` 精确中断与等待；
   - 新增 `GET /api/chat/shutdown/candidates` 与升级 `POST /api/chat/shutdown`（幂等 `shutdownId`、精确 `(processId, sessionId, generationId)` 快照交集授权、先停接、先写意图、逐代次中断排空并按 §3.1 核验持久化证明）；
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
   - 实现 T1–T21，更新 `hardware-acceleration-settings.test.ts`；跑定向测试、全量单测（`--test-force-exit`）、typecheck、lint 与品牌/配色检查。
