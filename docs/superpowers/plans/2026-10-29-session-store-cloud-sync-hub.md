# Hub Versioned Session Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement task-by-task. Preserve the user's current-session sequential execution method; do not auto-delegate implementation.

**Goal:** 提供可幂等重试、防旧写覆盖、防删除复活的单向 App 快照接收协议。

**Architecture:** 独立同步状态表作为 ownership/version/tombstone 权威，事务内替换云展示。v1 与 v2 共用同键互斥，claim 后禁止 v1；不是在旧 timestamp 协议上追加可选字段。

**Tech Stack:** Go、Gin、GORM、现有 MySQL/SQLite 测试设施。

**Spec:** `../specs/2026-10-29-session-store-cloud-sync-design.md`（批准 v0.1）。本文保存在 App；执行时所有代码路径相对 agent-hub，不授权现在改 Hub。

## Global Constraints

- App → Hub 单向；无云编辑、下载恢复或多设备合并；tenant/user 只取认证上下文。
- protocolVersion=2，projectionVersion=1；version 十进制字符串，范围 1..9223372036854775807，claim 的 0 单独表示；拒绝负数、前导零、指数形式。
- `digest` 为 JCS 规范化业务 envelope 的 SHA-256 小写十六进制；digest 字段自身不参与。snapshotId 作为 envelope 身份也参与；禁止未知字段、非有限数字、重复 JSON key、非法 Unicode。
- 首版能力 maxRequestBytes=8388608（8 MiB，完整 UTF-8 请求体）；超限 413，不分片、不部分替换。该值是本计划的实现选择，App 以能力响应为准。
- 公共 wire 字段使用 camelCase；replace.payload={session,messages}，session 采用现有 SyncSessionPayload 元数据（去掉 messages）；messages 采用 SyncMessagePayload 加 ordinal（从 0 连续递增）。delete.payload=null。
- Hub 代码需独立授权、独立 worktree/PR、发布验证；本计划不能据本地源码推断线上支持。

## Review Focus

- int64 边界、重复 JSON key 与 Unicode 规范化：错误输入不能造成两端不同摘要（H1）。
- v1 push 与首个 claim 并发：不能绕开 ownership 检查（H2）。
- 首次键不存在时双写：没有行锁也必须只有一个赢家（H2）。
- 相同 created_at 和聚合消息顺序：按 ordinal 稳定展示（H3）。
- 其他删会话入口清掉 tombstone：不得被普通 cascade/后台清理复活（H3）。

## 文件与接口边界

- 新增 `internal/domain/chat/sync_protocol.go`：Envelope、SyncState、Reply、Version 校验与摘要；`sync_protocol_test.go`。
- 新增 `internal/infrastructure/persistence/chat_sync_repository.go`：claim/apply/status 的事务；同名 `_test.go`。
- 修改 `internal/infrastructure/persistence/chat_repository.go`：v1 锁/拒写、删除协作、排序；`internal/domain/chat/model.go` 和 `pkg/database/database.go`：迁移。
- 新增 `internal/application/services/chat_sync_service.go`、`internal/handler/chat_sync_handler.go` 及 `_test.go`；修改 `cmd/server/main.go` 注册路由。
- 新增 `internal/domain/chat/testdata/sync-v2-vectors.json`：跨语言固定输入、canonical bytes、digest、拒绝向量；App 保存同字节副本，联调核对 SHA-256。

### Task H1: Wire 契约与跨语言向量

**Interfaces:** `ParseEnvelope(raw []byte) (Envelope,error)`、`DigestEnvelope(e Envelope) (string,error)`；Envelope 含 protocolVersion/projectionVersion/sourceId/appSessionId/version/snapshotId/kind/payload/digest。`Owner{TenantID,UserID}` 不在 body；`Reply{status,state}`，state 包含 sourceId/version/snapshotId/digest/kind，claim 状态缺后三项。

- [ ] 写 `TestSyncEnvelopeVectors`：`require.Equal(t, vector.Digest, DigestEnvelope(parsed))`；覆盖 key 顺序、中文、转义、浮点 JCS 向量、最大 version；`require.Error` 验证重复 key、溢出、unknown field、摘要不匹配。
- [ ] 运行 `go test ./internal/domain/chat -run TestSyncEnvelope -count=1`，先确认缺接口/校验导致 FAIL。
- [ ] 实现严格解码与 JCS；选用经过向量验证的 RFC 8785 实现，不用普通 map JSON 排序冒充 JCS。新增依赖同时提交 go.mod/go.sum；固定向量由规范例子和独立参考工具核对，不能由被测函数生成 expected。
- [ ] 重跑同命令 PASS，确保 replace/delete 的摘要覆盖所有业务字段、message ordinal 和 snapshotId。
- [ ] 提交 `feat(sync): define versioned snapshot wire contract`，仅本任务路径。

### Task H2: Claim、版本比较、v1 隔离

**Interfaces:** `Claim(ctx context.Context, owner Owner, sessionID, sourceID, origin string) (SyncState,error)`；origin=native|imported。`Apply(ctx context.Context, owner Owner, e Envelope) (Reply,error)`；`GetState(ctx context.Context, owner Owner, sessionID string) (SyncState,error)`。

- [ ] 写真实 DB 用例：新键 claim→claimed-empty/version0，无可见聊天；imported 可认领自己 v1 App 会话→claimed-legacy；native/v1 冲突；异租户/其他来源拒绝；重复 claim 幂等。
- [ ] 写并发反例：两 source 首次 claim、claim 与 v1 push、同 version 异摘要、版本 10 后版本 9。断言一个 owner、无旧正文覆盖。运行 `go test ./internal/infrastructure/persistence -run TestChatSync -count=1` 见 RED。
- [ ] 新增持久 sync-state（tenant/user/session 唯一、source、int64 version、当前确认身份、deleted）；GORM 自动迁移纳入 database.go。对不存在键先插入唯一占位，再锁同键；v1 也走这个锁，在 claimed/deleted 时拒绝。事务依赖数据库锁而非 Go mutex。
- [ ] 实现 H1 接口；applied/duplicate/conflict/superseded 精确返回；重复和拒绝不改展示。认证 source 绑定不信任 body 的 tenant/user。
- [ ] 重跑上述测试 PASS，并在 MySQL 测试 DSN 下验证真实并发锁语义（使用现有 `mysql_binding_fk_restrict_test.go` 环境约定；缺 DSN 记为门槛未完成，不能用 SQLite 替代）。
- [ ] 提交 `feat(sync): enforce snapshot ownership and versions`。

### Task H3: 原子 replace/delete 与有序读取

**Interfaces:** 使用 H2 Apply/GetState；projectionVersion=1 的 payload 转换保留 model_selection_id、既有内容格式和完整 metadata；ordinal 不修改原 created_at。

- [ ] 测试 `TestChatSyncAtomicReplace`：`old=[A,B]`→`new=[A2]` 后仅 A2；中途插入失败仍为旧状态；`ordinal=[0,1]` 同时间戳仍按原顺序读。
- [ ] 测试 `TestChatSyncDeleteWins`：replace/delete 两种到达顺序、超时重试、delete 后更高 replace、普通 DeleteSession 后迟到请求；断言永久 tombstone 且无正文。运行 H2 命令见 RED。
- [ ] 实现状态与展示写入同事务；新增 nullable sync ordinal，v2 列表按 ordinal 排，未同步的旧会话保留原时间排序。审计 DeleteSession/清理路径，不能 cascade 删除 sync-state；v2 管理会话不接受绕过协议的正文 mutation。
- [ ] 验证查询回显匹配，重复 delete 返回原删除身份；所有测试 PASS。
- [ ] 提交 `feat(sync): replace snapshots and retain deletion fences`。

### Task H4: HTTP 能力、状态、接收与发布门槛

**Interfaces:** `GET /api/v2/chat/sync/capabilities`；`POST /api/v2/chat/sync/sessions/:id/claim`（sourceId,origin）；`PUT /api/v2/chat/sync/sessions/:id`（Envelope）；`GET /api/v2/chat/sync/sessions/:id`（SyncState）。能力含 protocolVersions、projectionVersions、digestAlgorithm、maxRequestBytes、tombstone=true、serverIdentity。

- [ ] handler 测试：401/403、URL/body id 不同、超过 8 MiB、能力不匹配、伪造 tenant、重复 key；assert 无 DB 变更。未知键 GET=404 not-found；claimed=200；applied/duplicate/superseded=200；conflict/deleted replace=409 且附状态；payload invalid=400。
- [ ] `go test ./internal/handler -run TestChatSync -count=1` 见 RED；新增 service/handler 和认证路由，sourceId 不是身份凭证，不开放到无用户身份的 push-key 入口。
- [ ] 运行 `go test ./internal/domain/chat ./internal/infrastructure/persistence ./internal/application/services ./internal/handler ./pkg/database` 与项目 CI；负向 MySQL 集成必须通过。
- [ ] 提交 `feat(sync): expose authenticated snapshot protocol v2`，单独 Hub PR。未经授权不部署；发布后用测试账号验证能力和 v1 拒绝，交 App 真实 endpoint/版本证据。

## 交接和自审

H1 向量/接口供 App A1；H2/H3 供 A4 对照 mock；H4 部署是 A6 联调与生产启用的前提。Spec §3→H2/H4，§6→H1–H4，§8→H3，§9/10→H4 与 App A6；没有用 timestamp 或 SDK revision 替代 syncVersion。
