# 远程 Provider Catalog 同步设计

## 背景

middle-ground 已提供 `/api/v1/providers` 接口，返回完整 provider preset 配置（含 `defaultModels`）。当前 `src/lib/provider-catalog.ts` 中所有 preset 和模型列表均为硬编码，导致 remote 新增/删除/修改 provider 或模型时需要发版客户端。

本设计将 `provider-catalog.ts` 中的模型列表全部删除，改为从 middle-ground 拉取后缓存到本地 SQLite，并在应用启动、刷新页面、进入 provider 页面时同步远程列表。

## 目标

- `provider-catalog.ts` 不再硬编码任何模型列表。
- provider preset 配置（含模型）从 middle-ground `/api/v1/providers` 拉取。
- 本地 SQLite 缓存拉取结果，支持离线使用上次缓存。
- 远程列表减少时，本地缓存同步减少（全量覆盖）。
- 同步触发点：应用启动、页面刷新、进入 `/settings` provider 页面。

## 非目标

- 不改 OAuth / token 获取逻辑，继续使用现有 `ipcFetch` JWT 代理。
- 不删除用户已创建的 `api_providers` 记录或 `provider_models` 自定义模型。
- 不增加定时后台同步。
- 不在本地保留任何硬编码 fallback provider/model。

## 数据模型

### 新增表 `provider_presets`

```sql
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
```

- `default_models_json`：远程 `defaultModels` 数组原样 JSON 化。
- `fields_json`：远程 `fields` 数组原样 JSON 化。
- `synced_at`：最后一次成功同步时间。

### 用户数据表保持不变

- `api_providers`：用户已连接的 provider 实例。
- `provider_models`：用户维度自定义模型/历史模型。

### 类型调整

`src/types/index.ts` 新增/调整：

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

## 数据流

```
middle-ground /api/v1/providers
  ↓ (ipcFetch, JWT)
provider-catalog-sync.ts syncProviderCatalog()
  ↓ 全量覆盖写入
SQLite provider_presets
  ↓ 读取
provider-catalog.ts getVendorPresets() / getPreset(key)
  ↓
provider-service.ts / provider-resolver.ts / UI
```

## 同步层

### 新增 `src/lib/provider-catalog-sync.ts`

```ts
export async function syncProviderCatalog(): Promise<boolean>;
export function getVendorPresets(): VendorPreset[];
export function getPreset(key: string): VendorPreset | undefined;
export function getDefaultModelsForProvider(presetKey?: string | null): CatalogModel[];
export function clearProviderCatalogCache(): void;
```

- `syncProviderCatalog()`
  1. 调用 `ipcFetch('/api/v1/providers')`。
  2. 校验响应格式 `{ success: true, data: RemoteProviderPreset[] }`。
  3. 事务内 `DELETE FROM provider_presets` 后批量 `INSERT`。
  4. 更新内存缓存，返回 `true`。
  5. 任何失败返回 `false`，保留现有缓存。

- 字段映射
  - `label`/`labelEn` → 本地 `labelKey`：若存在则使用，否则生成 `provider.field.${key}`。
  - `description`/`descriptionEn` 直接存表，UI 按当前 locale 选择显示。

### 新增 API 路由 `src/app/api/providers/sync/route.ts`

```ts
POST /api/providers/sync
→ { success: boolean, syncedAt?: string }
```

UI 在需要同步时先 POST 该路由，再 GET `/api/providers/models`。

## Service 与 UI 集成

### `src/lib/provider-catalog.ts`

- 删除 `VENDOR_PRESETS` 硬编码数组及所有 `defaultModels`。
- 保留 `Protocol`、`AuthStyle`、`CatalogModel`、`PresetField`、`VendorPreset` 类型。
- `VENDOR_PRESETS` 改为 `getVendorPresets()` 函数，从缓存表读取。
- `getPreset(key)`、`getDefaultModelsForProvider(key)`、`getIconKeyForProvider(...)` 改为读取缓存。
- 不再保留任何硬编码 fallback provider/model。

### `src/lib/provider-service.ts`

- `createFromPreset`、`updateProvider`、`getAllModelGroups`、`mergeBuiltinProvider`、`ensureProviderExists` 全部改用缓存函数。
- `ensureProviderExists()`：仅在存在 builtin 缓存 preset 时自动创建；无缓存时不创建。

### `src/lib/provider-resolver.ts`

- `availableModels` 来源改为缓存 preset `defaultModels` + DB `provider_models`。
- `inferAuthStyleFromProvider` 从缓存 preset 读取。

### UI 调整

- `src/components/settings/ProviderManager.tsx`：
  - mount 时先 `POST /api/providers/sync`。
  - 使用 `getVendorPresets()` 渲染 preset 列表。
- `src/hooks/useProviderModels.ts`、`src/app/chat/page.tsx`、`src/components/bridge/BridgeSection.tsx`、`src/components/layout/resolve-default-model.ts`：
  - 继续请求 `/api/providers/models`。
  - 可选择性在 mount 时触发 `/api/providers/sync` 以尽早刷新。

## Migration

新增 migration step `src/lib/db/migrations/steps/provider-presets-cache.ts`：

```ts
export const providerPresetsCache: MigrationStep = {
  name: 'provider-presets-cache',
  migrate(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS provider_presets (...)`);
  },
};
```

在 `src/lib/db/migrations/steps/index.ts` 中注册。

## 全量覆盖与数据边界

- `provider_presets` 表完全由 remote 拥有，同步时先清空再写入。
- 远程删除 preset：本地缓存删除；对应用户 provider 仍保留，但模型列表为空。
- 远程减少模型：本地缓存更新后，`getAllModelGroups()` 返回的模型列表同步减少。
- 用户自定义模型（`provider_models`）不受影响，仍然与缓存模型合并展示。

## 错误处理

- 同步失败：保留现有缓存，UI 继续使用旧数据。
- 首次启动且网络失败：缓存为空，模型列表为空，provider 页面显示无可用 provider。
- 远程响应格式异常：记录 warn，不覆盖缓存。

## 测试

### 新增 `src/__tests__/unit/provider-catalog-sync.test.ts`

覆盖：

- 同步成功时 `provider_presets` 被清空并写入新数据。
- 同步失败时缓存表不变。
- 远程减少模型后 `getDefaultModelsForProvider` 返回减少后的列表。
- 远程删除 preset 后 `getPreset` 返回 `undefined`。
- `getAllModelGroups` 正确合并缓存模型与用户自定义模型。

### 现有测试更新

- `src/__tests__/unit/provider-service.test.ts`
- `src/__tests__/unit/provider-resolver.test.ts`
- `src/__tests__/unit/provider-test-connection.test.ts`

更新预设引用，使用 mock 缓存数据。

## 文件变更清单

| 文件 | 变更 |
|------|------|
| `src/types/index.ts` | 新增 `RemoteProviderPreset`、`RemoteProviderField` 类型 |
| `src/lib/provider-catalog.ts` | 删除硬编码模型列表；改为读取缓存 |
| `src/lib/provider-catalog-sync.ts` | 新增同步与缓存读取模块 |
| `src/lib/db/migrations/steps/provider-presets-cache.ts` | 新增 migration |
| `src/lib/db/migrations/steps/index.ts` | 注册 migration |
| `src/lib/provider-service.ts` | 使用缓存 preset/model |
| `src/lib/provider-resolver.ts` | 使用缓存 preset/model |
| `src/app/api/providers/sync/route.ts` | 新增同步 API |
| `src/components/settings/ProviderManager.tsx` | mount 触发同步 |
| `src/__tests__/unit/provider-catalog-sync.test.ts` | 新增同步单元测试 |
| `src/__tests__/unit/provider-service.test.ts` | 更新测试数据 |
| `src/__tests__/unit/provider-resolver.test.ts` | 更新测试数据 |
| `src/__tests__/unit/provider-test-connection.test.ts` | 更新测试数据 |

## 验证步骤

1. 运行 `npm run typecheck` 无错误。
2. 运行 `npm run lint` 无新增错误。
3. 运行 `npm run test:unit` 通过。
4. 启动 dev server，进入 `/settings`：
   - 网络正常时，provider 列表和模型列表与 middle-ground 一致。
   - 远程减少模型后刷新页面，本地模型列表同步减少。
   - 断网后刷新页面，使用上次缓存。
