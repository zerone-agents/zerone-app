# Electron 更新「跳板版本」设计

- 日期：2026-06-30
- 状态：已确认
- 范围：在 0.8.0 设置一个更新检查点，所有低于 0.8.0 的版本必须先升级到 0.8.0，才能继续升级到 1.0.0。

## 背景

当前自动更新基于 `electron-updater` v6.8.3，generic provider 指向腾讯云 COS（`https://cos.yioneai.cn/updates`），单一更新流（`latest.yml` / `latest-mac.yml`），无版本门槛、无 channel。现版本 `0.7.7`。

1.0.0 的目标是**简化 DB 初始化**：删掉积累过多、每次启动都跑的增量迁移代码（`src/lib/db/migrations/steps/*` 共 19 步 + base schema 块），改为直接用一份固化规范 DDL（`CREATE TABLE IF NOT EXISTS`）初始化。

- **0.8.0** 是最后一个跑全量增量管线的版本，跑完后 DB 处于「固化规范态」。
- **1.0.0** 删除增量代码，直接 init。

**为什么必须跳板**：若 0.7.x 的旧 DB 直升 1.0.0，旧 DB 表结构仍是旧的，1.0.0 的 `CREATE TABLE IF NOT EXISTS` 对已存在的表是 no-op，DB 停在旧 schema → 损坏。0.8.0 是把任意旧 DB 拉到规范态的唯一桥梁。因此 `<0.8.0` 的版本必须经 0.8.0 中转。

### 关键架构约束（探索结论）

- SQLite 数据库由 Next.js 服务子进程（`utilityProcess.fork`，`electron/main.ts:498`）**独占**，主进程对 better-sqlite3 零访问。
- DB 迁移 `initDb`（`src/lib/db/migrations.ts:6`）是**懒触发**的，仅在首次访问 DB 时跑（`src/lib/db/connection.ts:58`），且现有 `/api/health` 不碰 DB。
- 启动顺序（`app.whenReady`，`main.ts:1326-1381`）：`runMemoryMigration()` → `startServer()` → `await waitForServer(port)`（仅轮询 `/api/health`）→ `initAutoUpdater(mainWindow)`（`main.ts:1379`）。
- 因此「`waitForServer` 通过 ≠ DB 迁移完成」。这是本设计要补的协调缺口。

## 设计决策

### 方案选型：静态双 manifest + 客户端 gate（方案 A）

不考虑服务端动态路由（SCF/边缘函数按 User-Agent 分发），因为现状是纯静态 COS，且需求是一次性跳板而非长期灰度平台。核心保证**完全由服务端 manifest 钉死**，不依赖客户端代码：

> 0.7.x 永远拿不到 1.0.0，因为 `latest.yml` 里压根没有 1.0.0。

### COS 文件布局

```
/updates/
  latest.yml  / latest-mac.yml   ← 默认 feed，发布期钉死在 0.8.0
  [0.8.0 安装包产物]
  next/
    latest.yml  / latest-mac.yml  ← 跳板后 feed，指向 1.0.0
    [1.0.0 安装包产物]
```

### gate 规则（写进 0.8.0 构建）

- 默认拉 `/updates/`（= 0.8.0 地板）。
- 当且仅当「`app.getVersion() === '0.8.0'` **且** DB 初始化已成功」→ `autoUpdater.setFeedURL('/updates/next/')`（= 1.0.0）。
- 1.0.0 及以后构建**不带**此 gate，正常用默认 feed。

### 让主进程知道 DB 就绪：改 health（已选）

让 `/api/health` 调用 `getDb()`（首次访问触发 `initDb` 全量增量管线）。于是现有 `waitForServer` 轮询 health 自然变成「DB 就绪」门槛——health 返回 200 = 全量增量已跑完。由于 `initAutoUpdater` 已在 `waitForServer` 之后执行，切 feed 时 DB 必已固化，几乎零新增协调代码。

`getDb()` 连接缓存，重复 health 轮询仅首次跑迁移，后续为 no-op。

### 规范态标记：SQLite `PRAGMA user_version`

用 SQLite 原生 `user_version`（存 DB 头部，无需建表）标记规范态：

- 0.8.0 `initDb` 成功后 `db.pragma('user_version = 800')`。
- 1.0.0 写 `user_version = 1000`，判据 `user_version < 800 → 拒绝启动`。

### 1.0.0 安全网（已选：加）

1.0.0 启动时：DB 非空且 `user_version < 800` → 拒绝启动，提示「请先安装 0.8.0」。防止跳板被绕过（用户手动拿 dmg 装到老数据上）导致静默损坏。约 15 行代码。

## 数据流

### ① 0.7.x → 0.8.0 → 1.0.0（核心跳板）

```
0.7.x 老客户端（代码改不了）
  → 拉 /updates/latest-mac.yml → 见 0.8.0（升级）
  → 静默下载 0.8.0 → 提示重启 → 安装 → 重启
0.8.0 启动
  → waitForServer 轮询 health(=getDb) → 全量增量跑完 → user_version=800
  → initAutoUpdater：gate 触发，setFeedURL('/updates/next/')
  → 检查更新 → 见 1.0.0 → 静默下载 → 提示重启 → 安装 → 重启
1.0.0
```

关键：0.7.x 永远拿不到 1.0.0，纯服务端钉死。

### ② 网站全新安装 1.0.0

`/apps/` 固定名下载链接直给 1.0.0。DB 空 → 跑固化 DDL + `user_version=1000`，安全网放行。

### ③ 0.8.0 全新装机

全量增量在空 DB 上跑 → 规范态 → gate 切 next feed → 升 1.0.0。

## 改动清单

### 0.8.0 发布版

| 文件 | 改动 |
|---|---|
| `src/app/api/health/route.ts` | 加 `getDb()` 调用，让 health 等同「DB init 完成」 |
| `src/lib/db/migrations.ts` | `initDb` 成功后 `db.pragma('user_version = 800')`。增量代码不动 |
| `electron/updater.ts` | 新增 `UPDATE_HOP` 配置（floor=`0.8.0`、nextFeedUrl=`/updates/next/`）；`initAutoUpdater` 首检前 `if (getVersion()===floor && dbReady) setFeedURL(nextFeedUrl)` |
| `electron/main.ts` | `waitForServer` 后 `initAutoUpdater(window, { dbReady: true })`（顺序已对，显式传信号） |

### 1.0.0 发布版

| 文件 | 改动 |
|---|---|
| `src/lib/db/migrations.ts` | 删 `steps/` + 增量管线，换固化 DDL（从 0.8.0 初始化后的 DB `sqlite3 .schema` dump）+ 写 `user_version=1000`；安全网：DB 非空且 `user_version<800` → 拒绝启动 |
| `electron/updater.ts` | `UPDATE_HOP = null`（不带 gate） |

### COS 发布操作

| 时机 | `/updates/latest*.yml` | `/updates/next/latest*.yml` |
|---|---|---|
| 0.8.0 发布 | 上传 0.8.0，钉住 | 不存在或占位 0.8.0 manifest |
| 1.0.0 发布 | 仍钉 0.8.0 | 上传 1.0.0 |
| 全员 ≥1.0.0 | 翻 1.0.0、撤钉（或无限期钉 0.8.0 规避 straggler） | 删除 |

## 错误处理与边界

核心原则：任何异常都让用户停在 0.8.0（已固化），绝不放行到 1.0.0 碰未固化 DB。

| 场景 | 行为 |
|---|---|
| 0.8.0 DB init 抛错 | health 返 500 → `waitForServer` 重试 → updater 永不切 next feed → 不推 1.0.0。需补 loading 页超时弹「DB 初始化失败 + 详情/重试」 |
| 跳板被绕过（手动 1.0.0 dmg 装到 0.7.x 数据） | 1.0.0 安全网拦截：DB 非空且 `user_version<800` → 拒绝启动 |
| 0.8.0 切 next feed 但 1.0.0 未上传 | next/ 放指向 0.8.0 的占位 manifest（避免 404 刷屏）→ 「无更新」 |
| 0.8.0→1.0.0 下载/安装失败 | 复用现有 update-retry（3 次重试）；gate 每次启动重判，不卡死 |
| 1.0.0 全新装机 | DB 空 → 固化 DDL + `user_version=1000`，安全网放行 |
| 长期不更新的 0.7.x（撤钉后才上线） | 若 latest.yml 已翻 1.0.0 → 直升 → 安全网拦截；建议 latest.yml 无限期钉 0.8.0 彻底规避 |

**双重启 UX**：跳板必然两次重启（0.7→0.8、0.8→1.0）。0.8.0→1.0.0 可选做成下载后自动重启（带「正在完成升级」提示）减 friction，列为可选项。

## 测试

### 单测（`node:test`，`src/__tests__/unit/`，相对路径 import）

- `hop-gate.test.ts`：纯函数 `decideFeed(appVersion, dbReady, hopConfig) → feedUrl`，覆盖 =0.8.0/dbReady、=0.8.0/dbNotReady、=1.0.0、无 hopConfig 分支
- `schema-version.test.ts`：`user_version` 读写 helper
- `safety-net.test.ts`：1.0.0 `decideStartup(dbEmpty, userVersion) → 'proceed' | 'refuse'`

### 手工/集成（本地静态服务器模拟双 feed）

- local server 吐 `/updates/`(0.8.0) + `/updates/next/`(1.0.0)，0.7.x 构建指向它 → 验证拉 0.8.0 → 装 → 迁移 → 切 next → 拉 1.0.0
- 安全网：造 `user_version=0` 且有数据的 DB，起 1.0.0 → 验证拒绝启动

真实 COS 端到端发布时手动验一次。

## 待办（发布前）

- 从 0.8.0 全量初始化后的 DB 生成 1.0.0 固化 DDL（`sqlite3 .schema` dump）。

## 已知限制（代码评审遗留）

1. **`dbReady`↔health 耦合隐式**：`main.ts` 在 `waitForServer` 后硬编码 `{ dbReady: true }`，其正确性完全依赖 `/api/health` 持续调用 `getDb()`。该依赖仅在 `main.ts` 注释与本文档中说明，health 端无显式标记。若将来有人改回 health 不碰 DB，gate 会静默失效、可能向未固化 DB 推 1.0.0。
   - **未采用强修复的原因**：让 `waitForServer` 解析 health body 的 `dbReady` 字段可运行时强制该契约（health 不带 dbReady 则启动超时失败，变静默为显式），但 `waitForServer` 是启动关键路径、无法单测，改动 blast radius 大；而本失效模式概率低且设计文档已记录此命门。保守起见不改启动链路。
   - **缓解**：任何改动 `/api/health` 的 PR 必须同步检查本跳板 gate（见 `electron/updater.ts` 的 `decideNextFeed` 与 `main.ts` 的 `dbReady`）。

2. **陈旧迁移锁会静默跳过盖戳**（pre-existing，现因跳板变得更重要）：若 `_migration_lock` 残留 `locked=1`（如迁移中进程被杀），`initDb` 在 `acquired.changes === 0` 处提前返回，**既不迁移也不盖戳**，但 `getDb()` 正常返回 → health 200 → `dbReady:true` → 可能向未迁移 DB 推 1.0.0。单进程架构下该分支正常不可达（`finally` 总会释放锁），概率低。
   - **缓解方向**（后续 tech-debt）：本架构下 fresh launch 持有的锁必为陈旧锁，应视为可恢复而非跳过。

