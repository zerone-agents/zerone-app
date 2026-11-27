# App Versioned Session Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement task-by-task. Preserve the user's current-session sequential execution method.

**Goal:** 从 SDK 权威历史向已授权 Hub 发送可恢复全量快照，不再读取旧 messages 或依赖 sync_last_at。

**Architecture:** 同事务版本推进→冻结不可变引用/展示属性→持久 outbox→Hub 精确确认。每目标/账号独立排队；正文仅由 SDK 保存，pin 防止未决快照引用被 GC。

**Tech Stack:** TypeScript、better-sqlite3、Electron、Next.js、现有 node:test。

**Spec:** `../specs/2026-10-29-session-store-cloud-sync-design.md`；配套 `2026-10-29-session-store-cloud-sync-hub.md`。

## Global Constraints

- 使用现有隔离 worktree/PR #213；SDK 4.0.1；不合并、不启用生产切换；不直接修改 Hub。
- 单向同步；无正文镜像、JSON fallback、云编辑、多设备合并；sourceId 持久化，version int64 十进制字符串，内部 BigInt。
- Wire 契约、端点、8 MiB 首版能力值和向量以 Hub H1/H4 为准；digest 覆盖 snapshotId；不能使用 JS Number 存 version。
- 同 version envelope 不可改写；SDK receipt 重试不多推进；每事务最多推进一次；删除 tombstone 不随会话 cascade。
- 页面文案提供 zh/en；新增/修改路由、页面前读取安装包 `node_modules/next/dist/docs/` 对应指南。依赖变更运行 npm install 并提交两个 manifest。
- 每任务 RED→GREEN→检查 diff→限定文件提交；不自动推送。Hub 先协议发布，App 生产同步后启用。

## Review Focus

- 大整数、Unicode、非有限值在 JCS/SQLite/JSON 边界不失真（A1）。
- 内嵌事务、跨进程 writer、SDK 重试与同事务多次 metadata 更新只增一次（A2）。
- GC/升级时未决旧投影仍能生成原 digest（A3）。
- 重复 tick、过期发送者和晚到回执不清除新 dirty（A4）。
- 登录切换时尚未返回的 HTTP 请求不得用新账号确认旧队列（A5）。

## 文件地图与依赖

- 新增 `src/lib/sync/v2/{protocol,schema,state,changes,snapshot,outbox,transport,coordinator,bindings}.ts`，各自负责 wire、SQL、身份/版本、事务钩子、投影、冻结队列、HTTP、恢复调度、账号准入。
- 修改 `src/lib/db/{migrations,sessions}.ts`、`src/lib/session-store/{sqlite-store,apply,annotations,runtime,purge}.ts`：同事务版本和 pin/删除协作；不把云 HTTP 放进 SDK adapter。
- 修改 `src/lib/sync/{sync-engine,sync-scheduler}.ts`、`electron/main.ts`；新建 `src/components/settings/CloudSyncSection.tsx`、`src/app/api/sync/config/route.ts`，接入 `src/app/settings/page.tsx`、`src/i18n/{zh,en}.ts`。
- 新增 `src/__tests__/unit/sync-v2-{protocol,state,snapshot,coordinator,bindings,cutover}.test.ts`，均被现有 `*.test.ts` glob 自动发现；向量位于 `src/__tests__/fixtures/sync-v2-vectors.json`。
- A1→A2→A3→A4→A5→A6；A1 依赖 H1，A4 可用 HTTP 边界模拟，A6 必须真 Hub H4。

### Task A1: Wire 与持久状态

**Interfaces:** `TargetKey={serverIdentity,origin,tenantId,userId}`；`SyncVersion=string`；`parseVersion(value:unknown):bigint`；`digestEnvelope(envelope:Envelope):string`；`installCloudSyncSchema(db):void`；`getSourceId(db):string`。Envelope/Reply 与 H1 完全一致。

- [ ] 向量测试写断言 `assert.equal(digestEnvelope(vector.envelope), vector.digest)`；max int64 保真、错误数字拒绝。真实 DB 重开 sourceId 不变，安装 schema 不启用同步，不清旧数据。
- [ ] 定向运行 `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/sync-v2-protocol.test.ts`，先 RED。后续任务仅替换末尾测试文件名。
- [ ] 实现协议严格解码/JCS 与增量 schema：sessions、targets、bindings、ack、outbox、outbox_records pins、sender_leases。outbox 唯一键 `(targetKey,appSessionId,version)`，ack/pins 无 chat_sessions 级联；删除最小身份永久保留。schema-version 在执行时读取当前最大值后追加迁移，不能重编号已有版本。
- [ ] 同命令 GREEN；跨语言向量文件 checksum 一致；运行 npm run typecheck。
- [ ] 提交 `feat(sync): add versioned local sync state`。

### Task A2: 同事务变更版本及来源准入

**Interfaces:** `withSyncChanges<T>(db, fn:(changes:SyncChanges)=>T):T`，`changes.touch(appSessionId:string):void`；`readSyncState(db,id):{sourceId,version,origin:'native'|'imported'|'pending',deleted}`。外层事务保存 touched Set，成功提交前每 id 增一次，嵌套共享集合，异常全部回滚；禁止 await。

- [ ] state 测试：真实 SDK append/revise/rollback 与 annotations、metadata-only 增版本；同事务两 touch 仅 +1；异常和相同 prepared 重试不增；todo/子会话不增；两 DB 连接顺序提交不丢版本。`assert.equal(after.version, '2')` 等固定预期。
- [ ] 用 A1 定向命令替换文件为 `sync-v2-state.test.ts`，RED。
- [ ] 实现 changes/state 并逐一接线：SDK 主正文成功路径、summary 显示索引、annotations、App metadata 写入口、首次绑定/新建/fork/导入激活。梳理所有直接 `UPDATE chat_sessions`，进入共享外层事务；不能只在 route/通知里 touch。receipt 命中在 touch 前返回。`withSyncChanges` 必须拥有最外层提交边界；发现未受控已开事务调用明确拒绝，不能提前 flush。
- [ ] 新建会话记 native；现存未导入记 pending；T9 完成导入的原子事务才记 imported。空分支不证明 imported。检查 int64 上限拒绝整笔变更，不能 wrap。
- [ ] GREEN + npm test；提交 `feat(sync): version visible changes atomically`。

### Task A3: 冻结 SDK 快照、引用 pin 与删除

**Interfaces:** `freezeSnapshot(db,target:TargetKey,id:string):FrozenEnvelope|null`；`materializeSnapshot(db,snapshotId:string):Envelope`；`prepareCloudDelete(db,id:string):void`（在既有 purge 外层事务内）；FrozenEnvelope 包含目标/源/版本/摘要、投影版本、最小 dispatch 状态，不含复制正文。

- [ ] snapshot 测试：freeze A→正文 revise B→重开 DB→重建仍为 A 且 digest 相等；pin 阻止普通 GC；annotation 后来变化不改旧快照；同 version 并发冻结只一 envelope。native 空历史允许，pending 不 claim/不冻结；全隐藏发送空 replace。
- [ ] 删除测试：pending pins 取消与 tombstone 原子；失败回滚；purge 后不可 materialize 已取消正文；SDK 仍被别的合法分支引用则仅保留那份权威数据。运行 snapshot 文件 RED。
- [ ] 以同一同步 SQLite 快照读取 state、完整有效历史、summary、annotations 和 metadata 并建立 pins，不在多次 await 间拼快照；复用历史聚合规则但用冻结属性，而不是后读可变 annotations。ordinal 连续；snapshotId 纳入 JCS；投影版本注册表保留未决版本。
- [ ] GC 在 `session-store/apply.ts` 增加 outbox pin 引用检查；purge 的开始/失败/最终完成分阶段处理，真正删除版本与取消正文队列在最终删除事务原子发生。释放 pins 后同事务再次回收已无其他合法引用的 records，避免较早 SDK 删除因 pins 保留正文。允许开始阶段阻止 dispatch，但失败不得谎报已删除。超限保留 blocked 状态，不发送截断快照。
- [ ] GREEN + npm test；提交 `feat(sync): freeze recoverable SDK snapshots`。

### Task A4: 发送、确认与重启协调

**Interfaces:** `SyncTransport.capabilities(target,credentials)`、`claim(target,id,sourceId,origin,credentials)`、`put(target,envelope,credentials)`、`getState(target,id,credentials)` 均 Promise；`syncTargetOnce(db,target,transport,credentials):Promise<SyncRunResult>`。credentials 仅本轮内存绑定 target，不存 SQL。

- [ ] coordinator 测试 mock 仅 HTTP：Hub 接受但丢响应→GET 匹配→ack；v1 发出时本地产生 v2→低版本 ack 不清 dirty；superseded 未知身份停机；批次部分失败仅确认成功会话。精确比对 source/version/snapshotId/digest/kind。
- [ ] 双协调器租约过期/晚响应、401、oversize、claim 崩溃、404/claimed-empty 恢复分别断言 pending/ack。运行 coordinator 文件 RED。
- [ ] 实现持久 sender lease `{owner,epoch,expiresAt}`，dispatch/本地确认事务检查持有者，过期旧执行者不得操作队列；Hub 版本仍防迟到 HTTP。恢复先查再重试同 envelope，GET claimed version0 不当作成功。只有本地可证的较新已知快照才处理 superseded；保留必要已解决确认身份，避免 GC 后失去证据。
- [ ] 替换 sync-engine 全局时间水位和旧 getMessagesBySessionForSync；不调用旧 v1 push。新能力不满足则返回 `unsupported`，本地聊天继续。sync-scheduler 单机重入 gate + SQL 多进程租约；每次运行捕获账号绑定。
- [ ] GREEN + npm test；提交 `feat(sync): reconcile exact snapshot acknowledgements`。

### Task A5: 显式授权范围、账号切换和 UI

**Interfaces:** `configureSync(db,target,selection:{sessionIds:string[],includeFuture:boolean}):void`；`pauseTarget(db,target):void`；`getSyncStatus(db,target):SyncStatus`。仅 native/imported 可选择；pending 导入会话完成后仍需范围确认，不偷偷纳入。

- [ ] bindings 测试：登录不建绑定；显式确认只绑定所选会话；启用后新建按 includeFuture 绑定；切换账号暂停旧队列，不把旧 tombstone 发给新账号；返回原账号需恢复授权；旧 HTTP 响应不能更新新目标 ack。
- [ ] Run bindings 文件 RED；实现 bindings/config route 和 CloudSyncSection，Electron main 的登录/退出/立即同步 handlers 改为目标绑定驱动，而不是登录即 startSyncScheduler。设置页显示 pending/blocked/conflict/unsupported/delete-pending，所有文案 zh/en。
- [ ] 协议不支持时暂停云同步，不禁用本地 SDK；无源证据的旧自动同步配置不等于新上传授权。关闭同步保留最小 tombstone 与暂停状态。
- [ ] GREEN + npm test；手动/浏览器检查账号切换和授权取消（不得上传真实历史作为测试）；提交 `feat(sync): require scoped cloud upload consent`。

### Task A6: 双端负向联调与安全切换

**Files:** 新增 `src/__tests__/unit/sync-v2-cutover.test.ts`、`scripts/verify-sync-v2.ts`；修改 `src/lib/session-store/cutover.ts`、现有部署/升级说明；依赖 H4 真实测试环境和 T9。

- [ ] cutover 测试：active 本地存储前旧 v1 调度停止；pending/import-unknown 绝不发空 replace；unsupported Hub 不启用云同步；升级后所有获准会话首次 v2 标脏，不能继承 sync_last_at。
- [ ] Run cutover 文件 RED；实现仅控制切换/能力探测的门禁，不用软失败重新开启旧发送。联调脚本只使用显式测试账号和随机会话，不触碰生产会话。
- [ ] 联调顺序：claim→replace→修订/隐藏全量替换→响应丢失查询→delete→迟到 replace/v1 拒写→换 source 拒绝；核对 Hub 状态及展示都一致。涵盖 MySQL、同时间戳 ordinal、8 MiB 边界和跨语言摘要。
- [ ] `npm test`、定向 lint、`npm run build`、`npm run electron:compile`、项目适用 E2E/真实 Hub 联调全通过；无凭据/Hub 不可用则记录门槛未完成，不宣称上线就绪。
- [ ] 整分支最终评审包含 T8/T9/T10，不以此六任务完成代替整个接入完成；提交 `test(sync): verify v2 cutover and recovery boundaries`，发布/推送/合并仍按用户授权。

## 自审与交接

Spec §3→A1/A5，§4→A2，§5→A3，§6/7→A1/A4，§8→A3/A4，§9/10→A5/A6。T9 导入激活、purge 分阶段事务、现有 direct metadata SQL 和 GC 都有明确接线；跨语言向量、lease 拒绝和账号边界有测试归属。

顺序实施方式沿用，不再要求选择执行模式；计划待用户审阅确认。Hub 部分仅为协作交付计划，需独立授权后实施。当前未改产品代码、未运行产品测试、未验证线上能力。
