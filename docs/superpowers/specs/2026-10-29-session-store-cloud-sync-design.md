# SessionStore 云同步契约：App → Hub

- 日期：2026-10-29
- 状态：v0.1 待设计审批；方案已选定，不代表实现或上线获批
- 归属：SQLite SessionStore 接入的 T8/T10 扩展，App PR #213
- 前置：2026-09-30-sqlite-session-store-integration-design.md

## 1. 已确认范围与方案

用户确认本次仅做 App → Hub 单向同步；不做云端编辑、下载恢复或多设备合并。用户选定版本化全量快照。SDK 是本地正文唯一真相源，Hub 是可重建的远端展示副本，不新增 App messages 正文镜像。

比较方案：

- **版本化全量快照（已选）**：沿用 Hub 整批替换语义，以独立版本和精确确认替代时间戳；处理修订、隐藏、回退简单，成本是重复传输完整会话。
- 增量操作：流量较低，但需另建云端操作日志、补洞、压缩与恢复协议，本次不采用。
- 时间戳补丁：无法可靠处理同毫秒更新、时钟回拨、并发发送和备份恢复，不作为正确性协议。

以下接口名和存储布局是设计建议；可在实施计划中调整命名，不能弱化语义。跨仓库实现分别评审；本文件不授权直接修改或发布 Hub。

## 2. 实际基线与缺口

已核对本地源码，未确认线上 Hub 部署版本：

- App `src/lib/sync/sync-engine.ts` 读取旧 messages；用 chat_sessions.updated_at 筛选，成功后把水位设为同步结束时间。
- SDK 提交更新 sdk_sessions，annotations 单独提交，均不保证推进 chat_sessions.updated_at。
- Hub `internal/infrastructure/persistence/chat_repository.go:PushSessions` 在事务内替换整会话消息，但 updated_at 不严格更新就跳过。

因此简单换 reader 不足：SDK-only 变化、同时间戳变化和请求期间的新变化都可能漏同步。新协议不沿用全局 sync_last_at；updated_at 仅作展示。

## 3. 同步身份、目标与权限

同步键是 `(target, authenticated tenant/user, appSessionId)`；target 为经配置确认的 Hub origin/API identity，不接受消息体中的租户身份。账号或 Hub 切换必须建立独立绑定、队列及确认状态，旧账号数据不得随新凭据自动发送。

**作者建议的准入默认值（随本文审批）**：登录不等于授权上传。用户启用某个目标/账号的同步时，明确确认拟绑定的本地历史会话范围；该确认事务建立逐会话 target/account 绑定。同步启用期间新建的聊天可自动绑定该已确认目标；启用前历史、切换账号后已有会话、首次导入的旧会话均不得凭登录自动扩大范围。切换目标/账号先暂停旧队列；用户需重新确认历史范围，拒绝确认则只同步以后新建会话。旧绑定/未决删除保留，仅在重新认证原账号且恢复该目标同步后发送。关闭同步不撤回已上传数据；本地删除仍记录原目标待确认 tombstone。

本地数据库首次安装生成持久化 sourceId（随机 UUID），存库不存进程内。Hub 首次接受会话时绑定 sourceId，此后其他 sourceId 写入同键返回 ownership-conflict；不能用更大版本抢占。fork 使用新的 appSessionId；同一会话不允许重新分配 sourceId 来绕过删除。

从备份恢复、复制数据库、重装丢失 sourceId 或本地版本落后于 Hub 时进入冲突状态，不自动取远端最大值再加一、不改 sourceId 自动覆盖。显式接管/恢复流程、多设备同时编辑不在本版范围；冲突必须可见且阻止生产者冒充已同步。复制数据库同时写入的安全底线为同版本异摘要冲突，不承诺自动检测所有复制情形或合并它们。

既有 v1 云会话的首次 v2 采用受认证用户约束的原子 claim：锁定同键并绑定 sourceId。服务端必须验证它是该用户拥有的 App 来源会话；runtime/其他来源不允许 claim。并发不同 source claim 仅一个成功。claim 不删除内容、不表示已同步；随后 v2 快照才替换。claim 后 v1 写该键必须被拒绝，防止旧 App 回写。

全新云端键也通过 claim：经认证用户创建仅含 source ownership 的同步占位，不创建可见聊天或消息；版本为 `0`、无 snapshotId/digest，GET 返回 `claimed-empty`。同 source 重复 claim 幂等，异 source 冲突；对已有 v1 会话则 `claimed-legacy`（版本同为 0），旧展示保留至首个 replace/delete。claim 与 v1 push 必须共用同键锁/唯一约束，不能检查后插入竞态。claim 后崩溃可由 GET 恢复；版本 0 的 claimed 状态不是快照确认，首次 envelope 从非零本地版本提交。已删除的键不允许 claim 清除 tombstone。

## 4. 版本与本地状态

每个 App 会话维护不可回退的 `syncVersion`（SQLite 正整数，JSON 用十进制字符串表示，避免 JS 精度丢失）。不是 SDK transcript revision：SDK revision 不涵盖 annotations、App metadata 或删除。

以下可见变化与 syncVersion 增量必须在同一 SQLite 事务提交，失败全部回滚：

- 主 SDK 会话正文提交、修订、回退、分支切换、compact、首次导入及绑定变化。
- 被导出的 annotations（反馈、隐藏等），以及影响 compact 投影的索引变化。
- 同步载荷中的 App 会话元数据变化（标题、模型选择、归档/隐藏等）。
- App 会话最终删除与 tombstone。单独 todo、后台/子代理正文不导出，不因其变化触发聊天同步。

一次事务最多推进一次；重复 operation receipt 命中不推进版本。实施采用受控事务钩子或 SQL 触发器均可，但必须逐入口审计、覆盖直接 metadata SQL 写入；不能依赖异步通知标脏。导入/首轮启用要为现存会话分配非零版本并标脏，不能认为旧 sync_last_at 代表 v2 已同步。

建议独立表（名称可调整）：

- `cloud_sync_sessions`：appSessionId、currentVersion、deleted、sourceId；不随 chat_sessions 级联删除。
- `cloud_sync_targets`：目标/账号绑定及协议能力；无 token 明文。
- `cloud_sync_ack`：按目标/账号/会话保存已确认版本、snapshotId、digest。
- `cloud_sync_outbox`：冻结的 envelope 身份、版本、投影版本、元数据/annotation 快照、不可变 SDK 引用、摘要、状态与重试信息。

dirty 判定为 currentVersion 大于该目标 ackVersion，或存在待确认删除/发送。不使用完成时刻作水位，不允许一批成功掩盖另一批失败。

## 5. 冻结快照，不复制权威正文

同一读事务取得 App metadata、syncVersion、SDK 当前主分支有效历史、必要 summary 记录及 annotations。投影按完整 UI 历史顺序，而非模型 context；不包含 superseded 版本、被隐藏正文、后台/子代理、Dreaming system scope、未提交流式预览或 legacy 档案。

compact 事件可按既有展示格式导出；运行时错误/进度、todos、文件实体上传不纳入本版载荷。附件仅保留现有内容引用并沿用现有 content-transformer；不把本地路径变成新上传授权。隐藏会话继续同步其 hidden 元数据；单条隐藏正文从快照移除。归档是元数据更新，不是删除。

空历史准入以持久来源状态判定，不靠 branches.length 猜测：切换后经新建入口建立的会话标记 `native`；旧会话仅在一次性导入原子完成后标记 `imported`。其他迁移中/unknown/失败状态暂停同步且不 claim。native/imported 会话即使 register-only、todo-only 或零条消息，也有权发送空 replace；全隐藏会话发送空 replace，明确清掉远端正文而保留会话元数据。旧会话缺失 transcript 不自动认定为空，必须由导入校验确认真实空历史后标记 imported。native 会话首次 claim 不能接管已有 v1 历史（视为身份冲突）；只有 imported 会话允许既有 v1 claim，避免意外清空历史。

冻结在短事务中建立 outbox 和引用 pin；正文仅引用 SDK 不可变 record，不另存 messages 镜像。冻结的 annotations、元数据、记录顺序和 projectionVersion 足以确定唯一 wire payload；内容转码不得依赖当前配置、当前时间或可变文件。pin 必须与 SDK record GC 协调，未决 outbox 引用不得被普通 GC 回收。

`snapshotId` 为一次冻结生成的 UUID；同一 version 只能有一个 envelope。序列化用确定性 JSON 规范（RFC 8785 JCS），`digest = SHA-256(canonical payload)`，覆盖 protocolVersion、projectionVersion、sourceId、appSessionId、version、kind 和全部快照内容；不包含凭据、HTTP header、重试次数。Hub 必须自行计算并核对摘要。

精确重试从已冻结引用和旧投影版本重建，不能拿最新正文凑旧 version。升级必须保留未决 outbox 所需的投影器；无法重建则阻塞并报告，不静默重解释摘要。首版不实现分片：超出协商大小明确失败且不推进确认；分页截断的历史不得冒充全量快照。

新版本产生时旧快照可以先完成，但旧回执只确认自己的 version。未发送的旧版本允许合并成最新快照；已经 dispatch/结果未知的 envelope 保留身份直到查询确认、被服务器明确报告 superseded 或删除流程安全替代。禁止变更已冻结 envelope 的正文/摘要。

## 6. Hub v2 协议（需要 Hub 配合）

新增版本化接口，不在旧 `/api/v1/chat/push` 上猜测兼容行为。建议能力查询、claim、快照 PUT 和状态 GET 四个入口；能力响应明确支持版本、投影版本、摘要算法、最大请求大小及 tombstone。

每请求只提交一个会话全量快照或 tombstone，便于逐会话重试。请求带 sourceId、appSessionId、version、snapshotId、digest、kind=`replace|delete`、payload。响应必须逐项回显这些身份和 `applied|duplicate|superseded|conflict|deleted`；HTTP 200 或批次 success 不能替代精确确认。

Hub 在同一数据库事务中锁定同步键，验证租户/用户、source ownership 与摘要，然后：

1. 无该键：须先完成 claim；不能由未绑定 source 自行创建覆盖。
2. version 等于 current：snapshotId/digest/kind 均一致则 duplicate；任一不同为 conflict，无写入。
3. version 小于 current：superseded，返回当前版本与当前 snapshotId/digest/kind，不重应用旧正文。
4. version 大于 current：若尚未删除，原子替换消息及 metadata，并更新当前同步版本和确认身份。允许跨版本跳跃，因载荷是完整快照。
5. tombstone 已生效：任何 replace（包括更大 version）拒绝为 deleted，不得复活；重复 delete 可返回现有 tombstone 身份，不重新生成内容。

同键首次写入并发需唯一约束及事务保证一个赢家；服务端版本比较不能依赖字符串字典序或客户端 timestamp。message 排序由快照显式 ordinal 决定，不靠 created_at 去重/排序；同 timestamp 的消息不得交换。云端展示 ID 采用投影稳定 ID，源 SDK message/record 身份可作 provenance，不作为授权。

状态 GET 返回当前 sourceId/version/snapshotId/digest/kind，按相同授权范围查询。App 对 applied/duplicate 仅在回显与本地 envelope 完全一致时提升 ack；superseded/deleted 只有匹配本地已知、更高版本 envelope 或 tombstone 才可确认相应版本。未知远端身份/更高版本必须冲突停机，不把它解释为自己的成功。

服务端至少保留当前版本完整确认身份与永久最小删除标记；旧版本不要求保存所有正文或所有回执。旧 envelope 的查询可返回已知较新快照状态，不能返回伪造的旧操作成功。

## 7. 发送、确认与恢复

- 每个目标/账号/会话只允许一个发送协调器；用持久租约协调多进程。HTTP 超时/进程崩溃不改变 snapshotId/version/digest。
- dispatch 前 outbox 已持久化；发送无需长期持有 SDK 写租约，后续会话写入可继续生成更高 currentVersion。
- 响应丢失后优先 GET 状态，匹配则确认；低于待发版本则重试原 envelope；无法查询则保留 pending，不能据失败通知判定未提交。
- 确认事务只提升对应版本，回收已解决 outbox pins；晚到低版本响应不能降低 ack 或清掉更高版本 dirty。
- 网络错误退避重试；401 暂停对应账号；权限、ownership、摘要或版本冲突需要明确诊断，不通过换源/换 ID 自动修复。
- 部分会话成功只提交其 ack。重启按目标/账号恢复队列，不从旧全局时间戳推导已同步范围。

## 8. 删除及防复活

仅最终删除（如 purge）生成 `delete`；归档仍发送 replace。删除时以同一事务推进高于所有已分配版本的 deleteVersion，留下本地 tombstone 和目标绑定。无正文 tombstone 不依赖 chat_sessions 存续。

删除优先于未发送 replace：停止本地新 replace dispatch，取消已冻结正文 outbox、释放 pins 并完成 SDK 删除，保留其 snapshotId/version/digest 等最小身份用于识别迟到响应。不能为重试保留用户已删除的额外正文副本。

已在网络中的 replace 无法保证撤回；Hub 先收 replace 后收 delete 会短暂展示旧状态，最终 delete 覆盖；先收 delete 后收 replace 则拒绝复活。删除未获 Hub 确认前显示待同步，不宣称已从云端移除。迟到 replace 回执不能确认 deleteVersion。

断网永久删除需持续保留本地最小 tombstone；Hub 同样永久保留最小删除身份。首版不自动回收它们、不支持同 appSessionId 重建会话。对从未同步的会话，保留本地删除身份；仅对曾绑定/曾 dispatch 的目标发送删除，不将它传播至后来切换的新账号。

## 9. 升级与落地顺序

1. Hub 增加能力/claim/v2 同步状态和全量替换事务，保持旧未 claim 会话兼容；不得假定线上已部署本地代码。
2. App 安装独立版本/outbox/pin/ack/tombstone schema，补齐所有导出变化的同事务版本推进。
3. App 在已激活 SessionStore 且目标能力通过后才启用 v2；历史现存会话完成导入后逐会话 claim + 首次完整 SDK 快照，不上传未导入的空历史覆盖云端。
4. v2 能力缺失时只暂停云同步并展示中英可诊断状态；本地 SessionStore 可继续工作，禁止回退旧 messages 或 v1 时间戳发送。启用本地新存储前必须先关闭旧同步调度器，切换不能留下 v1 发送窗口。
5. 上线门槛含 Hub/App 联调与旧客户端拒绝验证。App 本地测试绿不代表云同步发布完成。

## 10. 验收反例

1. SDK-only append/revise/rollback、annotation hidden/feedback、metadata-only 更新均标脏；失败事务/重复操作不多推进；todo/background 不触发正文同步。
2. 同毫秒连续修改、系统时钟回拨仍按版本同步；同步 v1 期间产生 v2，v1 ack 后 v2 保持 dirty。
3. Hub 提交后响应丢失、App 确认前崩溃、重启查询/重试同 envelope：零重复应用、零假成功。
4. 同 version 异 digest/snapshotId 拒绝；高版本先到再低版本不覆盖；首次并发 claim/commit 只允许一个有效结果。
5. 修订/回退/隐藏/归档后的完整快照使云端不残留旧正文；summary 与工具聚合顺序、同 timestamp 消息排序稳定。
6. 未决快照遇到 SDK GC、后续修订、进程重启/投影升级仍能生成原 digest；超限不截断、不确认。
7. purge 与 in-flight replace 两种到达顺序、迟到 ack、离线重启、旧客户端 v1 重放：最终不复活、不保留待发正文。
8. 账号/目标切换、source 冲突、备份恢复版本回退：不跨账号泄露、不自动抢占、不错误清 pending。
9. Hub 不支持 v2/401/超时/单会话失败：其他会话确认不受污染，未决项保留，本地聊天可继续。
10. 导入未完成、无 transcript、空会话、全隐藏历史区分明确；未导入会话不能以空快照覆盖云端。

## 11. 设计完成与实现门槛

本文件待用户审批；独立评阅只确认能否据此规划，不代替用户审批或实现验证。批准后补 App/Hub 分仓实施计划，先协议与负向联调，再切读入口和调度器；仍需完成整个 SessionStore 接入的性能、导入、备份和安全切换门槛。
