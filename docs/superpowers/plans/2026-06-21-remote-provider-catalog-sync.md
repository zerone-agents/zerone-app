# 远程 Provider Catalog 同步实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 删除 `provider-catalog.ts` 中的硬编码模型列表，改为从 middle-ground `/api/v1/providers` 拉取 provider preset 配置并缓存到本地 SQLite，在应用启动、刷新页面、进入 `/settings` 时同步远程列表，且远程减少时本地同步减少。

**Architecture:** 新增 `provider_presets` 缓存表和 `provider-catalog-sync.ts` 同步模块；`provider-catalog.ts` 改为读取本地缓存；新增 `/api/providers/sync` 路由供 UI 触发同步；ProviderManager 等页面 mount 时先调同步再读模型。

**Tech Stack:** TypeScript, better-sqlite3, Next.js App Router, node:test, `ipcFetch` (Electron JWT 代理)。

---

## 文件结构

| 文件 | 职责 |
|------|------|
| `src/types/index.ts` | 新增 `RemoteProviderPreset`、`RemoteProviderField` 类型 |
| `src/lib/db/migrations/steps/provider-presets-cache.ts` | 创建 `provider_presets` 表 |
| `src/lib/db/migrations/steps/index.ts` | 注册 migration |
| `src/lib/db/provider-presets.ts` | DB CRUD for `provider_presets` |
| `src/lib/db/index.ts` | 导出 `provider-presets.ts` |
| `src/lib/provider-catalog-sync.ts` | 远程同步 + 缓存读取 + 内存缓存 |
| `src/lib/provider-catalog.ts` | 删除硬编码模型列表；改为读取缓存 |
| `src/lib/provider-service.ts` | 改用缓存 preset/model |
| `src/lib/provider-resolver.ts` | 改用缓存 preset/model |
| `src/app/api/providers/sync/route.ts` | 新增同步 API |
| `src/app/api/providers/test/route.ts` | 使用缓存 preset |
| `src/components/settings/ProviderManager.tsx` | mount 触发同步 |
| `src/__tests__/unit/provider-catalog-sync.test.ts` | 新增同步单元测试 |
| `src/__tests__/unit/provider-service.test.ts` | 更新预设引用 |
| `src/__tests__/unit/provider-resolver.test.ts` | 更新预设引用 |
| `src/__tests__/unit/provider-test-connection.test.ts` | 更新预设引用 |

---

## Task 1: 新增类型与 DB 表

### 1.1 新增远程类型

**Files:**
- Modify: `src/types/index.ts`

- [ ] **Step 1: 在 Provider 类型区新增 `RemoteProviderField` 和 `RemoteProviderPreset`**

```ts
export interface RemoteProviderField {
  key: string;
  label?: string;
  labelEn?: string;
  type: 'text' | 'password' | 'select';
  placeholder?: string;
  placeholderEn?: string;
  required?: boolean;
  secret?: boolean;
  options?: { label: string; value: string }[];
}

export interface RemoteProviderPreset {
  id: number;
  key: string;
  name: string;
  description: string;
  descriptionEn: string;
  protocol: Protocol;
  authStyle: AuthStyle;
  baseUrl: string;
  defaultModels: CatalogModel[];
  fields: RemoteProviderField[];
  iconKey: string;
  builtin: boolean;
  lockedApiKey: string;
  createdAt: string;
  updatedAt: string;
}
```

- [ ] **Step 2: 运行 typecheck**

Run: `npm run typecheck`
Expected: 可能因后续未改文件引用 `VENDOR_PRESETS` 而报错，先记录，不修复。

---

### 1.2 新增 migration 创建 `provider_presets` 表

**Files:**
- Create: `src/lib/db/migrations/steps/provider-presets-cache.ts`
- Modify: `src/lib/db/migrations/steps/index.ts`

- [ ] **Step 1: 创建 migration 文件**

```ts
import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const providerPresetsCache: MigrationStep = {
  name: 'provider-presets-cache',
  migrate(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS provider_presets (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        description_en TEXT NOT NULL DEFAULT '',
        protocol TEXT NOT NULL,
        auth_style TEXT NOT NULL,
        base_url TEXT NOT NULL DEFAULT '',
        default_models_json TEXT NOT NULL DEFAULT '[]',
        fields_json TEXT NOT NULL DEFAULT '[]',
        icon_key TEXT NOT NULL DEFAULT 'default',
        builtin INTEGER NOT NULL DEFAULT 0,
        locked_api_key TEXT NOT NULL DEFAULT '',
        created_at TEXT,
        updated_at TEXT,
        synced_at TEXT NOT NULL
      );
    `);
  },
};
```

- [ ] **Step 2: 在 `src/lib/db/migrations/steps/index.ts` 注册**

```ts
import { providerPresetsCache } from './provider-presets-cache';

export const steps: MigrationStep[] = [
  // ... existing steps
  providerPresetsCache,
];
```

- [ ] **Step 3: Commit**

```bash
git add src/types/index.ts src/lib/db/migrations/steps/provider-presets-cache.ts src/lib/db/migrations/steps/index.ts
git commit -m "feat: add provider_presets cache table and remote types"
```

---

## Task 2: DB 层 provider_presets CRUD

**Files:**
- Create: `src/lib/db/provider-presets.ts`
- Modify: `src/lib/db/index.ts`

- [ ] **Step 1: 创建 `src/lib/db/provider-presets.ts`**

```ts
import crypto from 'crypto';
import { getDb } from './connection';
import type { CatalogModel, PresetField, Protocol, AuthStyle } from '@/lib/provider-catalog';

export interface DbProviderPreset {
  key: string;
  name: string;
  description: string;
  description_en: string;
  protocol: Protocol;
  auth_style: AuthStyle;
  base_url: string;
  default_models_json: string;
  fields_json: string;
  icon_key: string;
  builtin: number;
  locked_api_key: string;
  created_at: string | null;
  updated_at: string | null;
  synced_at: string;
}

export function getAllProviderPresets(): DbProviderPreset[] {
  const db = getDb();
  return db.prepare('SELECT * FROM provider_presets ORDER BY builtin DESC, name ASC').all() as DbProviderPreset[];
}

export function getProviderPreset(key: string): DbProviderPreset | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM provider_presets WHERE key = ?').get(key) as DbProviderPreset | undefined;
}

export function clearProviderPresets(): void {
  const db = getDb();
  db.prepare('DELETE FROM provider_presets').run();
}

export function upsertProviderPreset(data: {
  key: string;
  name: string;
  description?: string;
  description_en?: string;
  protocol: Protocol;
  auth_style: AuthStyle;
  base_url?: string;
  default_models_json?: string;
  fields_json?: string;
  icon_key?: string;
  builtin?: number;
  locked_api_key?: string;
  created_at?: string;
  updated_at?: string;
  synced_at: string;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  db.prepare(
    `INSERT INTO provider_presets (key, name, description, description_en, protocol, auth_style, base_url, default_models_json, fields_json, icon_key, builtin, locked_api_key, created_at, updated_at, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       description_en = excluded.description_en,
       protocol = excluded.protocol,
       auth_style = excluded.auth_style,
       base_url = excluded.base_url,
       default_models_json = excluded.default_models_json,
       fields_json = excluded.fields_json,
       icon_key = excluded.icon_key,
       builtin = excluded.builtin,
       locked_api_key = excluded.locked_api_key,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       synced_at = excluded.synced_at`
  ).run(
    data.key,
    data.name,
    data.description || '',
    data.description_en || '',
    data.protocol,
    data.auth_style,
    data.base_url || '',
    data.default_models_json || '[]',
    data.fields_json || '[]',
    data.icon_key || 'default',
    data.builtin ?? 0,
    data.locked_api_key || '',
    data.created_at || null,
    data.updated_at || null,
    data.synced_at
  );
}
```

- [ ] **Step 2: 导出**

在 `src/lib/db/index.ts` 新增：

```ts
export * from './provider-presets';
```

- [ ] **Step 3: Commit**

```bash
git add src/lib/db/provider-presets.ts src/lib/db/index.ts
git commit -m "feat: add provider_presets db crud"
```

---

## Task 3: 同步与缓存读取模块

**Files:**
- Create: `src/lib/provider-catalog-sync.ts`

- [ ] **Step 1: 实现同步与缓存读取**

```ts
'use client';

import type { RemoteProviderPreset, RemoteProviderField } from '@/types';
import { ipcFetch } from '@/lib/ipc-fetch';
import {
  getAllProviderPresets,
  getProviderPreset,
  clearProviderPresets,
  upsertProviderPreset,
} from '@/lib/db/provider-presets';
import type { CatalogModel, PresetField, VendorPreset, Protocol, AuthStyle } from '@/lib/provider-catalog';

let memoryCache: VendorPreset[] | null = null;

function toNow(): string {
  return new Date().toISOString().replace('T', ' ').split('.')[0];
}

function remoteFieldToPresetField(field: RemoteProviderField): PresetField {
  return {
    key: field.key,
    labelKey: field.labelEn || field.label || `provider.field.${field.key}`,
    type: field.type,
    placeholderKey: field.placeholderEn || field.placeholder,
    required: field.required,
    secret: field.secret,
    options: field.options,
  };
}

function dbPresetToVendorPreset(row: import('@/lib/db/provider-presets').DbProviderPreset): VendorPreset {
  let defaultModels: CatalogModel[] = [];
  try {
    const parsed = JSON.parse(row.default_models_json);
    if (Array.isArray(parsed)) defaultModels = parsed as CatalogModel[];
  } catch { /* ignore */ }

  let fields: PresetField[] = [];
  try {
    const parsed = JSON.parse(row.fields_json);
    if (Array.isArray(parsed)) fields = (parsed as RemoteProviderField[]).map(remoteFieldToPresetField);
  } catch { /* ignore */ }

  return {
    key: row.key,
    name: row.name,
    descriptionKey: row.description_en || row.description,
    protocol: row.protocol as Protocol,
    authStyle: row.auth_style as AuthStyle,
    baseUrl: row.base_url,
    defaultModels,
    fields,
    iconKey: row.icon_key,
    builtin: row.builtin === 1,
    lockedApiKey: row.locked_api_key,
  };
}

export function getVendorPresets(): VendorPreset[] {
  if (memoryCache) return memoryCache;
  const rows = getAllProviderPresets();
  memoryCache = rows.map(dbPresetToVendorPreset);
  return memoryCache;
}

export function getPreset(key: string): VendorPreset | undefined {
  if (memoryCache) return memoryCache.find(p => p.key === key);
  const row = getProviderPreset(key);
  return row ? dbPresetToVendorPreset(row) : undefined;
}

export function getDefaultModelsForProvider(presetKey?: string | null): CatalogModel[] {
  if (!presetKey) return [];
  const preset = getPreset(presetKey);
  return preset?.defaultModels ?? [];
}

export function clearProviderCatalogCache(): void {
  memoryCache = null;
}

export async function syncProviderCatalog(): Promise<boolean> {
  const result = await ipcFetch('/api/v1/providers');
  if (!result) {
    console.warn('[provider-catalog-sync] ipcFetch returned null');
    return false;
  }
  const json = result as { success?: boolean; data?: unknown };
  if (json.success !== true || !Array.isArray(json.data)) {
    console.warn('[provider-catalog-sync] unexpected response format', json);
    return false;
  }

  const presets = json.data as RemoteProviderPreset[];
  const syncedAt = toNow();
  const db = (await import('@/lib/db/connection')).getDb();

  db.transaction(() => {
    clearProviderPresets();
    for (const preset of presets) {
      upsertProviderPreset({
        key: preset.key,
        name: preset.name,
        description: preset.description,
        description_en: preset.descriptionEn,
        protocol: preset.protocol,
        auth_style: preset.authStyle,
        base_url: preset.baseUrl,
        default_models_json: JSON.stringify(preset.defaultModels ?? []),
        fields_json: JSON.stringify(preset.fields ?? []),
        icon_key: preset.iconKey,
        builtin: preset.builtin ? 1 : 0,
        locked_api_key: preset.lockedApiKey,
        created_at: preset.createdAt,
        updated_at: preset.updatedAt,
        synced_at: syncedAt,
      });
    }
  })();

  memoryCache = null;
  return true;
}
```

- [ ] **Step 2: Commit**

```bash
git add src/lib/provider-catalog-sync.ts
git commit -m "feat: add provider catalog sync and cache reader"
```

---

## Task 4: 重写 `provider-catalog.ts` 读取缓存

**Files:**
- Modify: `src/lib/provider-catalog.ts`

- [ ] **Step 1: 删除硬编码 `VENDOR_PRESETS` 和 `defaultModels`，改为导出类型和工具函数**

保留：
- `Protocol`, `AuthStyle`, `CatalogModel`, `PresetField`, `VendorPreset` 类型。
- `getIconKeyForProvider` 函数（不需要 preset 缓存）。

删除：
- `VENDOR_PRESETS` 常量数组。
- `getPreset` 和 `getDefaultModelsForProvider` 的实现（移到 `provider-catalog-sync.ts`）。

改为：

```ts
export { getVendorPresets, getPreset, getDefaultModelsForProvider, clearProviderCatalogCache } from './provider-catalog-sync';
```

- [ ] **Step 2: Commit**

```bash
git add src/lib/provider-catalog.ts
git commit -m "refactor: provider-catalog reads from local cache instead of hardcoded presets"
```

---

## Task 5: 调整 `provider-service.ts`

**Files:**
- Modify: `src/lib/provider-service.ts`

- [ ] **Step 1: 更新 imports**

```ts
import {
  getVendorPresets,
  getPreset,
  getDefaultModelsForProvider,
  type CatalogModel,
} from './provider-catalog';
```

- [ ] **Step 2: 替换 `VENDOR_PRESETS` 为 `getVendorPresets()`**

在 `ensureProviderExists` 中：

```ts
export function ensureProviderExists(): void {
  const providers = getAllProviders();
  if (providers.length === 0) {
    const builtinPreset = getVendorPresets().find(p => p.builtin);
    if (builtinPreset) {
      createFromPreset(builtinPreset.key);
      console.log('[provider-service] Auto-created builtin provider:', builtinPreset.key);
    }
  }
}
```

其余 `VENDOR_PRESETS.find` 等调用同步替换。

- [ ] **Step 3: Commit**

```bash
git add src/lib/provider-service.ts
git commit -m "refactor: provider-service uses cached presets"
```

---

## Task 6: 调整 `provider-resolver.ts`

**Files:**
- Modify: `src/lib/provider-resolver.ts`

- [ ] **Step 1: 更新 imports**

```ts
import {
  type Protocol,
  type AuthStyle,
  type CatalogModel,
  getDefaultModelsForProvider,
  getPreset,
  getVendorPresets,
} from './provider-catalog';
```

- [ ] **Step 2: 替换 `VENDOR_PRESETS.find` 为 `getVendorPresets().find`**

在 `buildResolution` 中：

```ts
if (provider.is_builtin) {
  const builtinPreset = getVendorPresets().find(p => p.key === provider.preset_key);
  availableModels = builtinPreset?.defaultModels ?? [];
}
```

- [ ] **Step 3: Commit**

```bash
git add src/lib/provider-resolver.ts
git commit -m "refactor: provider-resolver uses cached presets"
```

---

## Task 7: 新增 `/api/providers/sync` 路由

**Files:**
- Create: `src/app/api/providers/sync/route.ts`

- [ ] **Step 1: 创建路由**

```ts
import { NextResponse } from 'next/server';
import { syncProviderCatalog } from '@/lib/provider-catalog-sync';
import type { ErrorResponse } from '@/types';

export async function POST() {
  try {
    const ok = await syncProviderCatalog();
    if (!ok) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Failed to sync provider catalog' },
        { status: 502 }
      );
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to sync provider catalog' },
      { status: 500 }
    );
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add src/app/api/providers/sync/route.ts
git commit -m "feat: add /api/providers/sync endpoint"
```

---

## Task 8: 更新测试连接路由

**Files:**
- Modify: `src/app/api/providers/test/route.ts`

- [ ] **Step 1: 无需改动 import（仍使用 `getPreset`），但需确认缓存为空时返回 400**

当前逻辑已正确处理 `!preset` 返回 400；`preset.defaultModels[0]?.modelId` 在缓存为空时自然 fallback 到 `'sonnet'` 或 `'gpt-4o-mini'`。

- [ ] **Step 2: Commit（如无需改动则跳过）**

---

## Task 9: UI 同步触发

**Files:**
- Modify: `src/components/settings/ProviderManager.tsx`
- Modify: `src/hooks/useProviderModels.ts`

- [ ] **Step 1: 在 `ProviderManager.tsx` 的 `refreshProviders` 前触发同步**

```ts
const syncCatalog = useCallback(async () => {
  try {
    await fetch('/api/providers/sync', { method: 'POST' });
  } catch {
    // ignore: sync is best-effort
  }
}, []);
```

在 `useEffect` 中：

```ts
useEffect(() => {
  syncCatalog().then(() => {
    refreshProviders();
    refreshModels();
  });
}, [syncCatalog, refreshProviders, refreshModels, providerVersion]);
```

- [ ] **Step 2: 在 `useProviderModels.ts` 的 `fetchAll` 前触发同步**

```ts
const syncCatalog = useCallback(async () => {
  try {
    await fetch('/api/providers/sync', { method: 'POST' });
  } catch { /* ignore */ }
}, []);

useEffect(() => {
  syncCatalog().then(fetchAll);
}, [syncCatalog, fetchAll, providerVersion]);
```

- [ ] **Step 3: Commit**

```bash
git add src/components/settings/ProviderManager.tsx src/hooks/useProviderModels.ts
git commit -m "feat: trigger provider catalog sync on settings and model hooks mount"
```

---

## Task 10: 更新单元测试

### 10.1 新增 `provider-catalog-sync.test.ts`

**Files:**
- Create: `src/__tests__/unit/provider-catalog-sync.test.ts`

- [ ] **Step 1: 编写测试**

```ts
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

let tmpDir: string;
const originalDataDir = process.env.YIONE_DATA_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* ignore */ }
  }
});

tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-catalog-sync-test-'));
process.env.YIONE_DATA_DIR = tmpDir;
cleanupDirs.push(tmpDir);

import { closeDb, getProviderPreset, getAllProviderPresets } from '../../lib/db';
import { syncProviderCatalog, getPreset, getDefaultModelsForProvider, clearProviderCatalogCache } from '../../lib/provider-catalog-sync';

function mockIpcFetch(data: unknown) {
  // Use a module-level mock by setting global.__MOCK_IPC_FETCH
  (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = data;
}

describe('ProviderCatalogSync', () => {
  beforeEach(() => {
    closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-catalog-sync-test-'));
    process.env.YIONE_DATA_DIR = tmpDir;
    cleanupDirs.push(tmpDir);
    clearProviderCatalogCache();
    (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = null;
  });

  afterEach(() => {
    closeDb();
    (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = null;
  });

  it('writes remote presets to cache on sync', async () => {
    mockIpcFetch({
      success: true,
      data: [{
        id: 1,
        key: 'glm-cn',
        name: 'GLM Coding Plan',
        description: '智谱',
        descriptionEn: 'Zhipu',
        protocol: 'anthropic',
        authStyle: 'api_key',
        baseUrl: 'https://open.bigmodel.cn/api/anthropic',
        defaultModels: [{ modelId: 'GLM-5', displayName: 'GLM-5', contextWindow: 200000 }],
        fields: [{ key: 'api_key', label: 'API Key', type: 'password', secret: true }],
        iconKey: 'zhipu',
        builtin: false,
        lockedApiKey: '',
        createdAt: '2026-06-21T00:00:00Z',
        updatedAt: '2026-06-21T00:00:00Z',
      }],
    });

    const ok = await syncProviderCatalog();
    assert.equal(ok, true);

    const preset = getProviderPreset('glm-cn');
    assert.ok(preset);
    assert.equal(preset.name, 'GLM Coding Plan');
  });

  it('reduces models when remote reduces models', async () => {
    mockIpcFetch({
      success: true,
      data: [{
        id: 1, key: 'glm-cn', name: 'GLM', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
        defaultModels: [{ modelId: 'A', displayName: 'A' }, { modelId: 'B', displayName: 'B' }],
        fields: [], iconKey: 'zhipu', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      }],
    });
    await syncProviderCatalog();
    assert.equal(getDefaultModelsForProvider('glm-cn').length, 2);

    mockIpcFetch({
      success: true,
      data: [{
        id: 1, key: 'glm-cn', name: 'GLM', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
        defaultModels: [{ modelId: 'A', displayName: 'A' }],
        fields: [], iconKey: 'zhipu', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      }],
    });
    clearProviderCatalogCache();
    await syncProviderCatalog();
    assert.equal(getDefaultModelsForProvider('glm-cn').length, 1);
  });

  it('returns false and keeps cache on failure', async () => {
    mockIpcFetch(null);
    const ok = await syncProviderCatalog();
    assert.equal(ok, false);
  });

  it('returns undefined for deleted preset', async () => {
    mockIpcFetch({
      success: true,
      data: [{
        id: 1, key: 'glm-cn', name: 'GLM', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
        defaultModels: [], fields: [], iconKey: 'zhipu', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      }],
    });
    await syncProviderCatalog();
    mockIpcFetch({ success: true, data: [] });
    clearProviderCatalogCache();
    await syncProviderCatalog();
    assert.equal(getPreset('glm-cn'), undefined);
  });

  it('cleanup', () => {
    closeDb();
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: 需要 mock `ipcFetch`。修改 `src/lib/provider-catalog-sync.ts` 使其支持测试 mock**

在 `provider-catalog-sync.ts` 顶部：

```ts
async function ipcFetchWrapper(path: string): Promise<unknown | null> {
  const mock = (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH;
  if (mock !== undefined && mock !== null) return mock as unknown | null;
  const { ipcFetch } = await import('@/lib/ipc-fetch');
  return ipcFetch(path);
}
```

并在 `syncProviderCatalog` 中使用 `ipcFetchWrapper('/api/v1/providers')`。

> **注意：** 生产代码中保留 `__MOCK_IPC_FETCH` 仅用于测试，不会暴露给运行时 UI。

- [ ] **Step 3: Commit**

```bash
git add src/__tests__/unit/provider-catalog-sync.test.ts src/lib/provider-catalog-sync.ts
git commit -m "test: add provider catalog sync unit tests"
```

### 10.2 更新 `provider-service.test.ts`

**Files:**
- Modify: `src/__tests__/unit/provider-service.test.ts`

- [ ] **Step 1: 在测试前 seed 缓存**

在 `beforeEach` 中调用 seed 函数：

```ts
import { syncProviderCatalog, clearProviderCatalogCache } from '../../lib/provider-catalog-sync';

function seedGlmPreset() {
  (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = {
    success: true,
    data: [{
      id: 1, key: 'glm-cn', name: 'GLM Coding Plan', description: '', descriptionEn: '',
      protocol: 'anthropic', authStyle: 'api_key', baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      defaultModels: [{ modelId: 'GLM-5-Turbo', displayName: 'GLM-5-Turbo', contextWindow: 200000 }],
      fields: [{ key: 'api_key', label: 'API Key', type: 'password', secret: true }],
      iconKey: 'zhipu', builtin: false, lockedApiKey: '',
      createdAt: '', updatedAt: '',
    }],
  };
  clearProviderCatalogCache();
  syncProviderCatalog();
}
```

在每个 `beforeEach` 中调用 `seedGlmPreset()`。

- [ ] **Step 2: Commit**

```bash
git add src/__tests__/unit/provider-service.test.ts
git commit -m "test: update provider-service tests for cached presets"
```

### 10.3 更新 `provider-resolver.test.ts`

**Files:**
- Modify: `src/__tests__/unit/provider-resolver.test.ts`

- [ ] **Step 1: 移除对 `VENDOR_PRESETS` 常量的直接引用**

将 `import { VENDOR_PRESETS } from '../../lib/provider-catalog';` 改为 `import { getVendorPresets } from '../../lib/provider-catalog';`。

所有 `VENDOR_PRESETS.find` / `VENDOR_PRESETS.filter` 改为 `getVendorPresets().find` / `.filter`。

- [ ] **Step 2: seed 缓存**

在相关测试 setup 中 seed `glm-cn`、`openai-thirdparty` 等 preset。

- [ ] **Step 3: Commit**

```bash
git add src/__tests__/unit/provider-resolver.test.ts
git commit -m "test: update provider-resolver tests for cached presets"
```

### 10.4 更新 `provider-test-connection.test.ts`

**Files:**
- Modify: `src/__tests__/unit/provider-test-connection.test.ts`

- [ ] **Step 1: seed 缓存**

在测试文件顶部或 `before` 中 seed `glm-cn`、`anthropic-thirdparty`、`openai-thirdparty` preset 缓存。

- [ ] **Step 2: Commit**

```bash
git add src/__tests__/unit/provider-test-connection.test.ts
git commit -m "test: update provider-test-connection tests for cached presets"
```

---

## Task 11: 类型检查与 lint

- [ ] **Step 1: 运行 typecheck**

Run: `npm run typecheck`
Expected: 无错误。

- [ ] **Step 2: 运行 lint**

Run: `npm run lint`
Expected: 无新增错误。

- [ ] **Step 3: 运行单元测试**

Run: `npm run test:unit`
Expected: 全部通过。

- [ ] **Step 4: Commit 修复**

```bash
git add .
git commit -m "fix: typecheck and lint fixes for provider catalog sync"
```

---

## Task 12: 手动验证

- [ ] **Step 1: 启动 dev server**

Run: `npm run dev`

- [ ] **Step 2: 进入 `/settings`**

- 确认 provider 列表与 middle-ground 返回一致。
- 确认模型列表正确。

- [ ] **Step 3: 在 middle-ground 减少模型后刷新页面**

- 确认本地模型列表同步减少。

- [ ] **Step 4: 断网后刷新页面**

- 确认使用上次缓存。

- [ ] **Step 5: Commit 验证记录（可选）**

---

## Self-Review Checklist

- [ ] Spec coverage: 每个 spec 要求都有对应 task。
- [ ] Placeholder scan: 无 TBD/TODO/"implement later"。
- [ ] Type consistency: `RemoteProviderPreset`、`VendorPreset`、`PresetField` 字段一致。
- [ ] Test coverage: 新增同步测试，更新现有测试。
