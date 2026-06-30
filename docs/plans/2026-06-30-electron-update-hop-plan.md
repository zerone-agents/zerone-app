# Electron 更新跳板版本 Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 在 0.8.0 设置更新检查点，所有 `<0.8.0` 版本必须先升到 0.8.0（固化 DB schema）才能继续升 1.0.0（精简 DB 初始化）。

**Architecture:** 静态双 manifest（`/updates/` 钉 0.8.0、`/updates/next/` 指 1.0.0）+ 写进 0.8.0 客户端的 gate。核心保证由服务端 manifest 钉死，不依赖客户端代码。DB 就绪信号通过让 `/api/health` 调 `getDb()` 实现，复用现有 `waitForServer` 门槛。规范态用 SQLite `PRAGMA user_version` 标记。

**Tech Stack:** electron-updater v6.8.3、better-sqlite3、Next.js App Router、node:test。

**Design doc:** `docs/plans/2026-06-30-electron-update-hop-design.md`

---

## 关键背景（实施前必读）

- 主进程（`electron/`）对 better-sqlite3 **零访问**；DB 由 Next.js 服务子进程独占。
- DB 迁移 `initDb`（`src/lib/db/migrations.ts:6`）懒触发，首次 `getDb()` 时跑（`src/lib/db/connection.ts:58`）。
- 启动顺序：`await waitForServer(port)`（`main.ts:1349`）→ `initAutoUpdater(mainWindow)`（`main.ts:1379`，**仅生产构建**，dev 分支不调）。
- 现有 `updater.ts` 已有从 `../src/lib/*` 导入的先例（`update-retry`），electron esbuild 会打包这些导入。
- 测试运行：DB 相关单测必须走 Electron node（`npm run test:unit`），因为 better-sqlite3 按 Electron ABI 重建。纯函数测试同命令即可。
- 单文件跑 DB 测试：`cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/<file>.test.ts`

---

## Phase 1 — 0.8.0 跳板机制（现在可实施）

### Task 1: schema-version 读写 helper

**Files:**
- Create: `src/lib/db/schema-version.ts`
- Test: `src/__tests__/unit/schema-version.test.ts`

**Step 1: Write the failing test**

`src/__tests__/unit/schema-version.test.ts`:
```ts
/**
 * Tests for schema version (PRAGMA user_version) helpers.
 *
 * Run with: npm run test:unit
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import {
  CANONICAL_SCHEMA_VERSION,
  getSchemaVersion,
  setSchemaVersion,
} from '../../lib/db/schema-version';

describe('schema-version', () => {
  it('reads the default user_version of 0 on a fresh database', () => {
    const db = new Database(':memory:');
    assert.equal(getSchemaVersion(db), 0);
    db.close();
  });

  it('writes and reads back the canonical schema version', () => {
    const db = new Database(':memory:');
    setSchemaVersion(db, CANONICAL_SCHEMA_VERSION);
    assert.equal(getSchemaVersion(db), CANONICAL_SCHEMA_VERSION);
    db.close();
  });

  it('is idempotent when setting the same version twice', () => {
    const db = new Database(':memory:');
    setSchemaVersion(db, 800);
    setSchemaVersion(db, 800);
    assert.equal(getSchemaVersion(db), 800);
    db.close();
  });
});
```

**Step 2: Run test to verify it fails**

Run: `cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/schema-version.test.ts`
Expected: FAIL — `Cannot find module '../../lib/db/schema-version'`

**Step 3: Write minimal implementation**

`src/lib/db/schema-version.ts`:
```ts
import type Database from 'better-sqlite3';

/** Schema version stamped once the DB reaches the 0.8.0 canonical state. */
export const CANONICAL_SCHEMA_VERSION = 800;

export function getSchemaVersion(db: Database.Database): number {
  return db.pragma('user_version', { simple: true }) as number;
}

export function setSchemaVersion(db: Database.Database, version: number): void {
  db.pragma(`user_version = ${version}`);
}
```

**Step 4: Run test to verify it passes**

Run: `cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/schema-version.test.ts`
Expected: PASS (3 tests)

**Step 5: Commit**

```bash
git add src/lib/db/schema-version.ts src/__tests__/unit/schema-version.test.ts
git commit -m "feat(db): add PRAGMA user_version schema-version helpers"
```

---

### Task 2: initDb 成功后盖规范态戳

**Files:**
- Modify: `src/lib/db/migrations.ts:6-26`（`initDb` 函数）
- Test: 追加到 `src/__tests__/unit/schema-version.test.ts`

**Step 1: Write the failing test**

在 `src/__tests__/unit/schema-version.test.ts` 末尾追加一个 describe：
```ts
import { initDb } from '../../lib/db/migrations';

describe('initDb schema stamp', () => {
  it('stamps the canonical schema version after a successful init', () => {
    const db = new Database(':memory:');
    initDb(db);
    assert.equal(getSchemaVersion(db), CANONICAL_SCHEMA_VERSION);
    db.close();
  });
});
```

**Step 2: Run test to verify it fails**

Run: `cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/schema-version.test.ts`
Expected: FAIL — `getSchemaVersion(db)` 返回 `0`，期望 `800`

> 若 `initDb` 在 `:memory:` 上因某迁移步骤抛错而无法运行，改为用 `YIONE_DATA_DIR=<tmpdir>` + `getDb()` 路径（参考 `db-shutdown.test.ts`）。

**Step 3: Write minimal implementation**

`src/lib/db/migrations.ts` 顶部加导入：
```ts
import { setSchemaVersion, CANONICAL_SCHEMA_VERSION } from './schema-version';
```

修改 `initDb` 的 try 块（约 `:20-25`），在 `ensureFtsIntegrity(db)` 之后、`finally` 之前盖戳：
```ts
  try {
    runMigrations(db);
    ensureFtsIntegrity(db);
    setSchemaVersion(db, CANONICAL_SCHEMA_VERSION);
  } finally {
    db.prepare("UPDATE _migration_lock SET locked = 0 WHERE id = 1").run();
  }
```

**Step 4: Run test to verify it passes**

Run: `cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/schema-version.test.ts`
Expected: PASS (4 tests)

再跑全量回归：`npm run test:unit` —— 确保未破坏现有 DB 测试。

**Step 5: Commit**

```bash
git add src/lib/db/migrations.ts src/__tests__/unit/schema-version.test.ts
git commit -m "feat(db): stamp canonical schema version on successful initDb"
```

---

### Task 3: 跳板 gate 纯函数 + 配置

**Files:**
- Create: `src/lib/update-hop.ts`
- Test: `src/__tests__/unit/update-hop.test.ts`

**Step 1: Write the failing test**

`src/__tests__/unit/update-hop.test.ts`:
```ts
/**
 * Tests for update hop (checkpoint version) feed-switch logic.
 *
 * Run with: npm run test:unit
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { decideNextFeed, UPDATE_HOP } from '../../lib/update-hop';

describe('decideNextFeed', () => {
  it('returns the next feed URL at the floor version when DB is ready', () => {
    assert.equal(decideNextFeed('0.8.0', true, UPDATE_HOP), UPDATE_HOP!.nextFeedUrl);
  });

  it('returns null when DB is not ready (do not switch feed yet)', () => {
    assert.equal(decideNextFeed('0.8.0', false, UPDATE_HOP), null);
  });

  it('returns null for the post-floor version 1.0.0', () => {
    assert.equal(decideNextFeed('1.0.0', true, UPDATE_HOP), null);
  });

  it('returns null for a pre-floor version 0.7.7', () => {
    assert.equal(decideNextFeed('0.7.7', true, UPDATE_HOP), null);
  });

  it('returns null when no hop is configured (1.0.0+ builds)', () => {
    assert.equal(decideNextFeed('0.8.0', true, null), null);
  });
});
```

**Step 2: Run test to verify it fails**

Run: `cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/update-hop.test.ts`
Expected: FAIL — `Cannot find module '../../lib/update-hop'`

**Step 3: Write minimal implementation**

`src/lib/update-hop.ts`:
```ts
export interface UpdateHopConfig {
  /** Build version that must run its DB migration before proceeding. */
  floorVersion: string;
  /** Generic-provider feed URL serving the post-hop release (1.0.0). */
  nextFeedUrl: string;
}

/**
 * Present in the 0.8.0 build so it switches to the "next" feed once its DB
 * migration has solidified the schema. Set to `null` in 1.0.0+ builds.
 */
export const UPDATE_HOP: UpdateHopConfig | null = {
  floorVersion: '0.8.0',
  nextFeedUrl: 'https://cos.yioneai.cn/updates/next/',
};

/**
 * Decide whether the updater should switch to the post-hop feed.
 * Returns the next feed URL only when this build IS the hop floor AND the DB
 * has finished initialising; otherwise null (use the default feed as-is).
 */
export function decideNextFeed(
  appVersion: string,
  dbReady: boolean,
  hop: UpdateHopConfig | null,
): string | null {
  if (!hop) return null;
  if (appVersion !== hop.floorVersion) return null;
  if (!dbReady) return null;
  return hop.nextFeedUrl;
}
```

**Step 4: Run test to verify it passes**

Run: `cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/update-hop.test.ts`
Expected: PASS (5 tests)

**Step 5: Commit**

```bash
git add src/lib/update-hop.ts src/__tests__/unit/update-hop.test.ts
git commit -m "feat(updater): add update hop feed-switch decision logic"
```

---

### Task 4: 把 gate 接进 updater

**Files:**
- Modify: `electron/updater.ts:32`（`initAutoUpdater` 签名）与 `:125`（首次 check 前）

**Step 1: 修改实现**

`electron/updater.ts` 顶部导入区加（紧挨现有 `update-retry` 导入之后）：
```ts
import { UPDATE_HOP, decideNextFeed } from '../src/lib/update-hop';
```

修改 `initAutoUpdater` 签名（`:32`）接收就绪信号：
```ts
export function initAutoUpdater(mainWindow: BrowserWindow, opts: { dbReady?: boolean } = {}) {
```

在 `autoUpdater.checkForUpdates()`（`:125`）**之前**插入 feed 切换：
```ts
  const nextFeed = decideNextFeed(app.getVersion(), opts.dbReady === true, UPDATE_HOP);
  if (nextFeed) {
    autoUpdater.setFeedURL({ provider: 'generic', url: nextFeed });
    console.log(`[updater] Hop floor reached — switched to next feed: ${nextFeed}`);
  }

  autoUpdater.checkForUpdates().catch((err) => {
```

**Step 2: 类型检查 + lint**

Run: `npm run typecheck && npm run lint`
Expected: 无错误。

> 说明：`app.getVersion()` 在 0.8.0 构建返回 `'0.8.0'`（读 package.json version），与 `floorVersion` 精确匹配。1.0.0 构建因 `UPDATE_HOP` 为 null（见 Phase 2 Task 10）自动跳过。

**Step 3: Commit**

```bash
git add electron/updater.ts
git commit -m "feat(updater): switch to next feed at hop floor when DB is ready"
```

---

### Task 5: 让 /api/health 等同「DB 就绪」

**Files:**
- Modify: `src/app/api/health/route.ts`（整文件 5 行）

**Step 1: 修改实现**

`src/app/api/health/route.ts`：
```ts
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';

export async function GET() {
  try {
    getDb();
    return NextResponse.json({ status: 'ok' });
  } catch (err) {
    return NextResponse.json(
      { status: 'error', error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
```

> 这让 `waitForServer`（`main.ts:1349` 轮询 health）自然变成「DB init 完成」门槛。`getDb()` 连接缓存，重复轮询仅首次跑迁移，后续为 no-op。

**Step 2: 类型检查 + lint**

Run: `npm run typecheck && npm run lint`
Expected: 无错误。

**Step 3: Commit**

```bash
git add src/app/api/health/route.ts
git commit -m "feat(health): make /api/health gate on DB initialisation"
```

---

### Task 6: 把 dbReady 传给 initAutoUpdater

**Files:**
- Modify: `electron/main.ts:1377-1380`

**Step 1: 修改实现**

`electron/main.ts` 约 `:1377-1380`：
```ts
      // Initialize auto-updater after server is ready (health now guarantees DB init done)
      if (mainWindow) {
        initAutoUpdater(mainWindow, { dbReady: true });
      }
```

> 该调用已在 `await waitForServer(port)`（`:1349`）之后；health 现已 DB 感知，故 `dbReady: true` 成立。dev 分支不调 `initAutoUpdater`，无需改动。

**Step 2: 类型检查 + lint**

Run: `npm run typecheck && npm run lint`
Expected: 无错误。

**Step 3: Commit**

```bash
git add electron/main.ts
git commit -m "feat(main): pass dbReady to initAutoUpdater after server ready"
```

---

### Task 7: 全量验证

**Step 1: 类型 + lint + 单测**

Run: `npm run typecheck && npm run lint && npm run test:unit`
Expected: 全部通过。

**Step 2: 颜色 lint（手动，AGENTS 要求）**

Run: `npm run lint:colors`
Expected: 无输出/无违规。

**Step 3: 手工本地双 feed 跳板验证**

起一个本地静态服务器模拟 COS 双 feed：
```bash
mkdir -p /tmp/hop-test/updates/next
# 把 0.8.0 的 latest-mac.yml + 安装包放 /tmp/hop-test/updates/
# 把 1.0.0 的 latest-mac.yml + 安装包放 /tmp/hop-test/updates/next/
# 临时改 electron-builder.yml publish.url 指向 http://127.0.0.1:8080/updates/ （验证后还原）
npx http-server /tmp/hop-test -p 8080
```
验证：一个旧版本构建指向本地 feed → 拉到 0.8.0 → 装好重启 → 迁移盖戳 800 → gate 切 next feed → 拉到 1.0.0。

> 若搭本地全流程成本高，至少验证 `decideNextFeed` 在 0.8.0 构建 + dbReady 时返回 next URL（日志 `[updater] Hop floor reached — switched to next feed`）。

**Step 4: Commit（如有验证遗留改动）**

```bash
git status   # 确认无意外改动；electron-builder.yml 若临时改过必须还原
```

---

## Phase 2 — 1.0.0（0.8.0 发布后才实施）

> 前置：0.8.0 已发布并固化 schema；从 0.8.0 初始化后的 DB 执行 `sqlite3 ~/.yione/yione.db ".schema"` dump 出规范 DDL。

### Task 8: 安全网纯函数（可现在写测，1.0.0 接线）

**Files:**
- Modify: `src/lib/db/schema-version.ts`（加 `decideStartup`）
- Test: 追加到 `src/__tests__/unit/schema-version.test.ts`

**Step 1: Write the failing test**

追加到 `src/__tests__/unit/schema-version.test.ts`：
```ts
import { decideStartup } from '../../lib/db/schema-version';

describe('decideStartup', () => {
  it('proceeds on a fresh (empty) database regardless of schema version', () => {
    assert.equal(decideStartup(true, 0), 'proceed');
  });

  it('proceeds when an existing DB has the canonical schema version', () => {
    assert.equal(decideStartup(false, 800), 'proceed');
    assert.equal(decideStartup(false, 1000), 'proceed');
  });

  it('refuses when an existing DB is below the canonical schema version', () => {
    assert.equal(decideStartup(false, 0), 'refuse');
    assert.equal(decideStartup(false, 799), 'refuse');
  });
});
```

**Step 2: Run test to verify it fails**

Run: `cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/schema-version.test.ts`
Expected: FAIL — `decideStartup is not a function`

**Step 3: Write minimal implementation**

追加到 `src/lib/db/schema-version.ts`：
```ts
export type StartupDecision = 'proceed' | 'refuse';

/**
 * Decide whether 1.0.0 (no incremental migrations) may start on an existing DB.
 * Fresh/empty DBs always proceed; existing DBs must already be at or above the
 * canonical schema version (i.e. have been through 0.8.0).
 */
export function decideStartup(
  dbEmpty: boolean,
  schemaVersion: number,
  minSchemaVersion: number = CANONICAL_SCHEMA_VERSION,
): StartupDecision {
  if (dbEmpty) return 'proceed';
  return schemaVersion >= minSchemaVersion ? 'proceed' : 'refuse';
}
```

**Step 4: Run test to verify it passes**

Run: `cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/schema-version.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/db/schema-version.ts src/__tests__/unit/schema-version.test.ts
git commit -m "feat(db): add startup safety-net decision for post-hop builds"
```

---

### Task 9: 1.0.0 用固化 DDL 替换增量初始化 + 接安全网（发布门控）

> 依赖 Task 8 + 0.8.0 已发布的 schema dump。此处为步骤大纲，实施时按 dump 补全 DDL。

**Files:**
- Modify: `src/lib/db/migrations.ts`（`runMigrations` / `migrateDb` 大改）
- 删除：`src/lib/db/migrations/steps/*`（及 `steps/index.ts` 引用）

**Steps:**
1. 从 0.8.0 初始化后的 DB dump 规范 DDL：`sqlite3 ~/.yione/yione.db ".schema"`，整理成单块 `CREATE TABLE IF NOT EXISTS ...`（含索引）。
2. 重写 `runMigrations`：用固化 DDL 替换原 `:31-309` 大块 + `migrateDb` 调用。删除 `steps` 导入与 `migrateDb`。
3. 保留 `ensureFtsIntegrity`（仍每次启动校验 FTS 一致性）。
4. `initDb` 成功后 `setSchemaVersion(db, 1000)`。
5. 接安全网：`initDb` 开头判断 —— 取 `dbEmpty`（如 `chat_sessions` 行数为 0 且 `user_version===0` 视为空）与 `getSchemaVersion`，`decideStartup` 返回 `'refuse'` 时抛错并在主进程 catch 处弹「请先安装 0.8.0」（参考 `main.ts:1385` 的 `dialog.showErrorBox` 模式；需经 IPC/health 500 传递，见设计文档错误处理）。
6. 跑 `npm run test:unit`，更新受影响的 DB 测试（删除依赖已移除迁移步骤的测试）。

**Commit:**
```bash
git commit -m "refactor(db): replace incremental migrations with canonical schema (1.0.0)"
```

---

### Task 10: 1.0.0 关闭 hop gate（发布门控）

**Files:**
- Modify: `src/lib/update-hop.ts`

**Step 1:** 把 `UPDATE_HOP` 改为 `null`：
```ts
export const UPDATE_HOP: UpdateHopConfig | null = null;
```

**Step 2:** `npm run typecheck && npm run lint && npm run test:unit`
Expected: `update-hop.test.ts` 中 `UPDATE_HOP` 相关断言需相应更新（floor 分支此时为 null）—— 调整测试或保留 `decideNextFeed` 直接传 config 对象。

**Step 3: Commit**
```bash
git commit -m "chore(updater): disable hop gate for 1.0.0"
```

---

## 发布运维清单（COS）

| 时机 | 操作 |
|---|---|
| 0.8.0 发布 | 上传 0.8.0 产物到 `/updates/`，`latest.yml`/`latest-mac.yml` **钉在 0.8.0**；`/updates/next/` 放指向 0.8.0 的占位 manifest（避免 404） |
| 1.0.0 发布 | 上传 1.0.0 产物到 `/updates/next/`（**不动**默认 `/updates/`，仍钉 0.8.0）；`/apps/` 固定名下载链接可指 1.0.0（新装用） |
| 全员 ≥1.0.0 | 默认 `/updates/latest*.yml` 翻 1.0.0、撤钉（或无限期钉 0.8.0 规避 straggler）；删除 `/updates/next/` |

## 自检（每次提交前）

- Pre-commit hook 自动跑 `lint-staged` → `tsc --noEmit` → `tsx --test`
- 改了颜色：手动 `npm run lint:colors`
- 改了 DB schema：确认 `src/lib/db.ts`（本仓为 `src/lib/db/`）与 `src/types/index.ts` 同步
- i18n 改动：同步 `src/i18n/en.ts` 与 `zh.ts`
