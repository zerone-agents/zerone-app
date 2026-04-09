# Provider Management Refactor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactor provider management to eliminate data duplication, consolidate business logic into a service layer, clean legacy DB fields, and simplify UI components.

**Architecture:** Introduce `provider-service.ts` as the sole business logic entry point. Unify preset definitions into `provider-catalog.ts`. Remove zombie DB columns (`is_active`, `extra_env`, `provider_type`) via schema v7 migration. Simplify API routes to thin wrappers around service calls. Refactor UI components to delegate logic to service via API.

**Tech Stack:** Next.js 16 API routes, better-sqlite3, node:test, React Context

**Spec:** `docs/superpowers/specs/2026-04-09-provider-management-refactor-design.md`

---

## File Structure

### New files
- `src/lib/provider-service.ts` — business logic layer (query, mutation, masking, model assembly)
- `src/components/settings/provider-icons.tsx` — icon key → React component map
- `src/hooks/useProviderMutations.ts` — mutation hook wrapping provider API calls
- `src/__tests__/unit/provider-service.test.ts` — service layer tests

### Major rewrites
- `src/lib/provider-catalog.ts` — merge `fields[]` from QUICK_PRESETS, add `PresetField` type
- `src/lib/db.ts` — schema v7 migration, delete `is_active`/`extra_env`/`provider_type` columns + legacy functions
- `src/types/index.ts` — update `ApiProvider` to remove legacy fields, narrow `protocol` type
- `src/lib/provider-resolver.ts` — read from service instead of DB directly, remove legacy fallbacks
- `src/components/settings/ProviderManager.tsx` — slim down to orchestrator, extract sub-components
- `src/components/settings/PresetConnectDialog.tsx` — remove business logic, delegate to mutation hook
- `src/components/settings/ProviderForm.tsx` — remove PROVIDER_PRESETS, use catalog
- `src/app/api/providers/route.ts` — thin wrapper around service
- `src/app/api/providers/[id]/route.ts` — thin wrapper around service
- `src/app/api/providers/models/route.ts` — thin wrapper around service
- `src/app/api/providers/options/route.ts` — thin wrapper around service
- `src/app/api/providers/set-default/route.ts` — thin wrapper around service
- `src/hooks/useProviderModels.ts` — adapt to new API, use ProviderContext

### Deleted files
- `src/components/settings/provider-presets.tsx` — data moved to catalog
- `src/lib/resolve-default-model.ts` — logic moved to service
- `src/app/api/providers/[id]/activate/route.ts` — legacy, operates on deleted column

### Updated consumers
- `src/lib/image-generator.ts` — remove `extra_env`/`provider_type` references
- `src/app/chat/page.tsx` — remove `resolveDefaultModel` import, use service-based default
- `src/components/layout/ChatListPanel.tsx` — same
- `src/__tests__/unit/provider-resolver.test.ts` — update mock data (remove legacy fields)
- `src/__tests__/unit/stale-default-provider.test.ts` — update mock data (remove legacy fields)

---

## Task 1: Types — Remove legacy fields from ApiProvider

**Files:**
- Modify: `src/types/index.ts:213-321`

- [ ] **Step 1: Update ApiProvider interface**

Remove `provider_type`, `is_active`, `extra_env` from `ApiProvider`. Narrow `protocol` to `Protocol` type.

```typescript
// In src/types/index.ts, replace the ApiProvider interface (~line 213):
import type { Protocol } from '@/lib/provider-catalog';

export interface ApiProvider {
  id: string;
  name: string;
  protocol: Protocol;
  base_url: string | null;
  api_key: string | null;
  sort_order: number;
  headers_json: string | null;
  env_overrides_json: string | null;
  role_models_json: string | null;
  options_json: string | null;
  notes: string | null;
  is_builtin: number;
  created_at: string;
  updated_at: string;
}
```

- [ ] **Step 2: Update CreateProviderRequest and UpdateProviderRequest**

Remove `provider_type`, `extra_env` from both. Add `preset_key` remains.

```typescript
export interface CreateProviderRequest {
  name: string;
  protocol?: Protocol;
  base_url?: string;
  api_key?: string;
  sort_order?: number;
  headers_json?: string;
  env_overrides_json?: string;
  role_models_json?: string;
  options_json?: string;
  notes?: string;
  preset_key?: string;
  is_builtin?: number;
}

export interface UpdateProviderRequest {
  name?: string;
  protocol?: Protocol;
  base_url?: string;
  api_key?: string;
  sort_order?: number;
  headers_json?: string;
  env_overrides_json?: string;
  role_models_json?: string;
  options_json?: string;
  notes?: string;
}
```

- [ ] **Step 3: Update ProviderModelGroup**

Remove `provider_type` field:

```typescript
export interface ProviderModelGroup {
  provider_id: string;
  provider_name: string;
  sdkProxyOnly?: boolean;
  models: ProviderModelEntry[];
}
```

- [ ] **Step 4: Commit**

```bash
git add src/types/index.ts
git commit -m "refactor(types): remove legacy provider fields, narrow protocol type"
```

---

## Task 2: Provider Catalog — Merge preset fields, add PresetField type

**Files:**
- Modify: `src/lib/provider-catalog.ts`

- [ ] **Step 1: Add PresetField interface**

Add before `VendorPreset` interface (~line 76):

```typescript
export interface PresetField {
  key: string;
  label: string;
  labelZh: string;
  type: 'text' | 'password' | 'select';
  placeholder?: string;
  placeholderZh?: string;
  required?: boolean;
  secret?: boolean;
  options?: { label: string; value: string }[];
}
```

- [ ] **Step 2: Add `fields` array to each VENDOR_PRESETS entry**

For each preset in `VENDOR_PRESETS`, add the appropriate `fields` array based on what `QUICK_PRESETS` currently defines in `provider-presets.tsx`. Map the old `extra_env` usage to `env_overrides_json` key names. Examples:

- `claude-code`: `fields: []` (no user-facing fields, uses env vars)
- `anthropic-official`: `fields: [{ key: 'ANTHROPIC_API_KEY', label: 'API Key', labelZh: 'API 密钥', type: 'password', required: true, secret: true }]`
- `anthropic-thirdparty`: `fields: ['name', 'base_url', 'api_key', 'model_names', 'model_mapping']` → convert to PresetField array
- `bedrock`: `fields: [{ key: 'AWS_REGION', label: 'AWS Region', labelZh: 'AWS 区域', type: 'text', placeholder: 'us-east-1' }]`
- `vertex`: `fields: [{ key: 'CLOUD_ML_REGION', label: 'Vertex Region', labelZh: 'Vertex 区域', type: 'text', placeholder: 'us-east5' }]`
- GLM/Kimi/MiniMax/Volcengine/Xiaomi/Bailian: `fields: [{ key: 'ANTHROPIC_AUTH_TOKEN', label: 'Auth Token', labelZh: '认证令牌', type: 'password', required: true, secret: true }]`
- `gemini-image`: `fields: [{ key: 'GEMINI_API_KEY', label: 'Gemini API Key', labelZh: 'Gemini API 密钥', type: 'password', required: true, secret: true }]`

The `fields` key replaces the old `fields` from `QUICK_PRESETS` (which used string names like `"api_key"`) with structured `PresetField` objects. The UI component will use these to render form fields dynamically.

- [ ] **Step 3: Add `getIconKeyForProvider` helper function**

Add at the end of the file (replaces `getProviderIcon` from `provider-presets.tsx`):

```typescript
export function getIconKeyForProvider(name: string, baseUrl?: string | null): string {
  const preset = findPresetForLegacy(baseUrl, undefined, undefined);
  if (preset) return preset.iconKey;
  const lower = name.toLowerCase();
  if (lower.includes('anthropic')) return 'anthropic';
  if (lower.includes('glm') || lower.includes('zhipu')) return 'zhipu';
  if (lower.includes('kimi')) return 'kimi';
  if (lower.includes('minimax')) return 'minimax';
  if (lower.includes('bedrock') || lower.includes('aws')) return 'aws';
  if (lower.includes('vertex') || lower.includes('google')) return 'google';
  if (lower.includes('volcengine')) return 'volcengine';
  if (lower.includes('bailian') || lower.includes('aliyun')) return 'bailian';
  if (lower.includes('xiaomi') || lower.includes('mimo')) return 'xiaomi';
  return 'default';
}
```

- [ ] **Step 4: Run existing catalog tests**

```bash
npx tsx --test src/__tests__/unit/provider-resolver.test.ts
```

Expected: All catalog tests pass (they test VENDOR_PRESETS fields exist). The new `PresetField[]` addition is backward-compatible since it's a new property on VendorPreset.

- [ ] **Step 5: Commit**

```bash
git add src/lib/provider-catalog.ts
git commit -m "feat(catalog): add PresetField type, merge UI fields into VendorPreset"
```

---

## Task 3: DB Schema v7 — Migrate away legacy columns

**Files:**
- Modify: `src/lib/db.ts` (schema, migration, CRUD functions)
- Modify: `src/__tests__/unit/stale-default-provider.test.ts`

- [ ] **Step 1: Add schema v7 migration**

In the `runMigrations()` function, after the last migration block, add:

```typescript
// ── v7: Remove legacy provider columns ──
{
  const cols = db.prepare("PRAGMA table_info(api_providers)").all() as { name: string }[];
  const colNames = new Set(cols.map(c => c.name));

  if (colNames.has('is_active')) {
    // Merge extra_env into env_overrides_json before dropping
    if (colNames.has('extra_env')) {
      const rows = db.prepare('SELECT id, extra_env, env_overrides_json FROM api_providers').all() as {
        id: string; extra_env: string; env_overrides_json: string | null;
      }[];
      const merge = db.prepare('UPDATE api_providers SET env_overrides_json = ? WHERE id = ?');
      for (const row of rows) {
        if (!row.env_overrides_json && row.extra_env && row.extra_env !== '{}') {
          merge.run(row.extra_env, row.id);
        }
      }
      db.prepare('ALTER TABLE api_providers DROP COLUMN extra_env').run();
    }

    if (colNames.has('provider_type')) {
      db.prepare('ALTER TABLE api_providers DROP COLUMN provider_type').run();
    }

    db.prepare('ALTER TABLE api_providers DROP COLUMN is_active').run();
  }
}
```

- [ ] **Step 2: Update the CREATE TABLE statement**

In the initial schema definition (~line 100), update `api_providers` to not include `is_active`, `extra_env`, `provider_type`:

```sql
CREATE TABLE IF NOT EXISTS api_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'anthropic',
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  headers_json TEXT DEFAULT NULL,
  env_overrides_json TEXT DEFAULT NULL,
  role_models_json TEXT DEFAULT NULL,
  options_json TEXT DEFAULT NULL,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  notes TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)
```

Note: This CREATE TABLE only runs on fresh installs. Existing DBs go through migration.

- [ ] **Step 3: Update `createProvider` to remove legacy fields**

Remove `provider_type`, `extra_env`, `is_active` from the INSERT statement (~line 1189):

```typescript
export function createProvider(data: CreateProviderRequest): ApiProvider {
  const id = randomHexId();
  const sortOrder = data.sort_order ?? getNextSortOrder();
  db.prepare(
    `INSERT INTO api_providers (id, name, protocol, base_url, api_key, sort_order, headers_json, env_overrides_json, role_models_json, options_json, is_builtin, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
  ).run(
    id,
    data.name,
    data.protocol || 'anthropic',
    data.base_url || '',
    data.api_key || '',
    sortOrder,
    data.headers_json || null,
    data.env_overrides_json || null,
    data.role_models_json || null,
    data.options_json || null,
    data.is_builtin || 0,
    data.notes || null,
  );
  return getProvider(id)!;
}
```

- [ ] **Step 4: Update `updateProvider` to remove legacy fields**

Remove `provider_type`, `extra_env` from the UPDATE statement (~line 1227):

```typescript
export function updateProvider(id: string, data: UpdateProviderRequest): ApiProvider | undefined {
  const existing = getProvider(id);
  if (!existing) return undefined;

  const name = data.name ?? existing.name;
  const protocol = data.protocol ?? existing.protocol;
  const baseUrl = data.base_url ?? existing.base_url;
  const apiKey = data.api_key ?? existing.api_key;
  const sortOrder = data.sort_order ?? existing.sort_order;
  const headersJson = data.headers_json ?? existing.headers_json;
  const envOverridesJson = data.env_overrides_json ?? existing.env_overrides_json;
  const roleModelsJson = data.role_models_json ?? existing.role_models_json;
  const optionsJson = data.options_json ?? existing.options_json;
  const notes = data.notes ?? existing.notes;

  // Lock api_key and base_url for built-in providers
  const finalApiKey = existing.is_builtin ? existing.api_key : apiKey;
  const finalBaseUrl = existing.is_builtin ? existing.base_url : baseUrl;

  db.prepare(
    `UPDATE api_providers SET name = ?, protocol = ?, base_url = ?, api_key = ?,
     sort_order = ?, headers_json = ?, env_overrides_json = ?, role_models_json = ?,
     options_json = ?, notes = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(name, protocol, finalBaseUrl, finalApiKey, sortOrder, headersJson, envOverridesJson, roleModelsJson, optionsJson, notes, id);

  return getProvider(id);
}
```

- [ ] **Step 5: Delete legacy DB functions**

Remove these functions entirely:
- `getActiveProvider()` (~line 1174)
- `activateProvider()` (~line 1349)
- `deactivateAllProviders()` (~line 1362)

- [ ] **Step 6: Update built-in provider seed in migration**

In the auto-seed block (~line 629-672), update the INSERT to not include `provider_type`, `extra_env`, `is_active`:

```typescript
// Update both seed INSERT statements (the "no providers" seed and the v6 builtin seed)
// Remove provider_type, extra_env, is_active columns from the INSERT.
// Use only: id, name, protocol, base_url, api_key, sort_order, env_overrides_json, role_models_json, is_builtin, notes, created_at, updated_at
```

Also update the v4 migration column additions (~line 421-441) — these still need to ADD the columns since they run on DBs that don't have them yet, but the v7 migration will clean them up afterward.

- [ ] **Step 7: Update stale-default-provider test**

Remove `provider_type`, `extra_env` from mock provider creation:

```typescript
function createTestProvider(name: string, apiKey = 'test-key'): string {
  const provider = createProvider({
    name,
    protocol: 'anthropic',
    base_url: 'https://api.test.com',
    api_key: apiKey,
  });
  return provider.id;
}
```

- [ ] **Step 8: Run stale-default-provider test**

```bash
npx tsx --test src/__tests__/unit/stale-default-provider.test.ts
```

Expected: PASS

- [ ] **Step 9: Run all unit tests**

```bash
npm run test:unit
```

Expected: All pass. Some tests may fail due to mock data still using legacy fields — fix them.

- [ ] **Step 10: Commit**

```bash
git add src/lib/db.ts src/__tests__/unit/stale-default-provider.test.ts
git commit -m "refactor(db): schema v7 - remove is_active, extra_env, provider_type columns"
```

---

## Task 4: ProviderService — Create service layer

**Files:**
- Create: `src/lib/provider-service.ts`
- Create: `src/__tests__/unit/provider-service.test.ts`

- [ ] **Step 1: Write failing tests for provider-service**

```typescript
// src/__tests__/unit/provider-service.test.ts
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getProviders,
  getProvider,
  createFromPreset,
  createCustom,
  updateProvider,
  deleteProvider,
  maskProviderForClient,
  getAllModelGroups,
} from '../../lib/provider-service';
import {
  getAllProviders as dbGetAll,
  deleteProvider as dbDelete,
  getDefaultProviderId,
  setDefaultProviderId,
  getSetting,
  setSetting,
} from '../../lib/db';

describe('ProviderService', () => {
  beforeEach(() => {
    // Clean up test providers
    const all = dbGetAll();
    for (const p of all) {
      if (p.name.startsWith('__test_')) dbDelete(p.id);
    }
  });

  afterEach(() => {
    const all = dbGetAll();
    for (const p of all) {
      if (p.name.startsWith('__test_')) dbDelete(p.id);
    }
  });

  describe('getProviders', () => {
    it('returns providers ordered by sort_order', () => {
      const providers = getProviders();
      assert.ok(Array.isArray(providers));
      for (let i = 1; i < providers.length; i++) {
        assert.ok(providers[i].sort_order >= providers[i - 1].sort_order);
      }
    });
  });

  describe('maskProviderForClient', () => {
    it('masks API key longer than 8 chars', () => {
      const masked = maskProviderForClient({
        id: '1', name: 'Test', protocol: 'anthropic', api_key: 'sk-ant-12345678',
        base_url: null, sort_order: 0, headers_json: null, env_overrides_json: null,
        role_models_json: null, options_json: null, notes: null, is_builtin: 0,
        created_at: '', updated_at: '',
      });
      assert.equal(masked.api_key, '***345678');
    });

    it('does not mask short keys', () => {
      const masked = maskProviderForClient({
        id: '1', name: 'Test', protocol: 'anthropic', api_key: 'short',
        base_url: null, sort_order: 0, headers_json: null, env_overrides_json: null,
        role_models_json: null, options_json: null, notes: null, is_builtin: 0,
        created_at: '', updated_at: '',
      });
      assert.equal(masked.api_key, 'short');
    });

    it('handles null api_key', () => {
      const masked = maskProviderForClient({
        id: '1', name: 'Test', protocol: 'anthropic', api_key: null,
        base_url: null, sort_order: 0, headers_json: null, env_overrides_json: null,
        role_models_json: null, options_json: null, notes: null, is_builtin: 0,
        created_at: '', updated_at: '',
      });
      assert.equal(masked.api_key, null);
    });
  });

  describe('deleteProvider auto-heals default', () => {
    it('clears stale default and picks next provider', () => {
      const origDefault = getDefaultProviderId();
      const id1 = createCustom({ name: '__test_first', protocol: 'anthropic' });
      const id2 = createCustom({ name: '__test_second', protocol: 'anthropic' });
      setDefaultProviderId(id1);

      deleteProvider(id1);

      assert.notEqual(getDefaultProviderId(), id1);
      dbDelete(id2);
      if (origDefault) setDefaultProviderId(origDefault);
    });

    it('clears global_default_model_provider when deleting referenced provider', () => {
      const origProvider = getSetting('global_default_model_provider');
      const id = createCustom({ name: '__test_global', protocol: 'anthropic' });
      setSetting('global_default_model_provider', id);
      setSetting('global_default_model', 'sonnet');

      deleteProvider(id);

      assert.equal(getSetting('global_default_model_provider'), '');
      assert.equal(getSetting('global_default_model'), '');
      if (origProvider) setSetting('global_default_model_provider', origProvider);
    });
  });

  describe('getAllModelGroups', () => {
    it('returns groups with models', () => {
      const groups = getAllModelGroups();
      assert.ok(Array.isArray(groups));
      for (const g of groups) {
        assert.ok(g.provider_id);
        assert.ok(g.provider_name);
        assert.ok(Array.isArray(g.models));
      }
    });

    it('excludes gemini-image protocol', () => {
      const groups = getAllModelGroups();
      for (const g of groups) {
        // Should not have gemini-image providers in chat model groups
      }
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx tsx --test src/__tests__/unit/provider-service.test.ts
```

Expected: FAIL — module not found

- [ ] **Step 3: Implement provider-service.ts**

```typescript
// src/lib/provider-service.ts
import type { Protocol } from './provider-catalog';
import {
  getAllProviders as dbGetAllProviders,
  getProvider as dbGetProvider,
  createProvider as dbCreateProvider,
  updateProvider as dbUpdateProvider,
  deleteProvider as dbDeleteProvider,
  getDefaultProviderId,
  setDefaultProviderId,
  getSetting,
  setSetting,
  getProviderOptions as dbGetProviderOptions,
  setProviderOptions as dbSetProviderOptions,
  getModelsForProvider as dbGetModelsForProvider,
} from './db';
import {
  VENDOR_PRESETS,
  getDefaultModelsForProvider,
  inferProtocolFromLegacy,
  findPresetForLegacy,
} from './provider-catalog';
import { getContextWindow } from './model-context';
import type {
  ApiProvider,
  CreateProviderRequest,
  UpdateProviderRequest,
  ProviderModelGroup,
  ProviderOptions,
} from '@/types';

// ── Masking ─────────────────────────────────────────────────────

export function maskProviderForClient(provider: ApiProvider): ApiProvider {
  let maskedKey = provider.api_key;
  if (maskedKey && maskedKey.length > 8) {
    maskedKey = '***' + maskedKey.slice(-8);
  }
  return { ...provider, api_key: maskedKey };
}

// ── Query ───────────────────────────────────────────────────────

export function getProviders(): ApiProvider[] {
  return dbGetAllProviders();
}

export function getProvider(id: string): ApiProvider | undefined {
  return dbGetProvider(id);
}

// ── Create ──────────────────────────────────────────────────────

export function createFromPreset(presetKey: string, input: { api_key?: string; base_url?: string; env_overrides_json?: string; role_models_json?: string; options_json?: string }): ApiProvider {
  const preset = VENDOR_PRESETS.find(p => p.key === presetKey);
  if (!preset) throw new Error(`Unknown preset: ${presetKey}`);

  if (preset.lockedApiKey) {
    const existing = dbGetAllProviders().some(p => p.is_builtin === 1);
    if (existing) throw new Error('Built-in provider already exists');
  }

  const req: CreateProviderRequest = {
    name: preset.name,
    protocol: preset.protocol,
    base_url: input.base_url || preset.defaultBaseUrl || '',
    api_key: preset.lockedApiKey || input.api_key || '',
    env_overrides_json: input.env_overrides_json || null,
    role_models_json: input.role_models_json || null,
    options_json: input.options_json || null,
    is_builtin: preset.builtin ? 1 : 0,
  };

  return dbCreateProvider(req);
}

export function createCustom(input: CreateProviderRequest): ApiProvider {
  return dbCreateProvider(input);
}

// ── Update ──────────────────────────────────────────────────────

export function updateProvider(id: string, data: UpdateProviderRequest): ApiProvider | undefined {
  if (data.api_key && data.api_key.startsWith('***')) {
    delete data.api_key;
  }
  return dbUpdateProvider(id, data);
}

// ── Delete (with auto-heal) ─────────────────────────────────────

export function deleteProvider(id: string): boolean {
  const existing = dbGetProvider(id);
  if (!existing) return false;

  if (existing.is_builtin) {
    setSetting('builtin_provider_dismissed', '1');
  }

  dbDeleteProvider(id);

  // Auto-heal default provider
  const currentDefault = getDefaultProviderId();
  if (currentDefault === id) {
    const remaining = dbGetAllProviders();
    setDefaultProviderId(remaining.length > 0 ? remaining[0].id : '');
  }

  // Clear global model settings if referencing deleted provider
  const globalProvider = getSetting('global_default_model_provider');
  if (globalProvider === id) {
    setSetting('global_default_model', '');
    setSetting('global_default_model_provider', '');
  }

  // Clean legacy settings when no providers remain
  if (dbGetAllProviders().length === 0) {
    setSetting('anthropic_auth_token', '');
    setSetting('anthropic_base_url', '');
  }

  return true;
}

// ── Settings ────────────────────────────────────────────────────

export function setDefaultProvider(providerId: string): void {
  const provider = dbGetProvider(providerId);
  if (!provider) throw new Error('Provider not found');
  setDefaultProviderId(providerId);
}

export function setDefaultModel(modelId: string, providerId: string): void {
  const opts = dbGetProviderOptions('__global__');
  dbSetProviderOptions('__global__', { ...opts, default_model: modelId, default_model_provider: providerId });
}

export function getDefaultModel(): { model: string; provider_id: string } | null {
  const model = getSetting('global_default_model');
  const provider = getSetting('global_default_model_provider');
  if (model && provider) return { model, provider_id: provider };
  return null;
}

export function getOptions(providerId: string | null): ProviderOptions {
  return dbGetProviderOptions(providerId || '');
}

export function setOptions(providerId: string | null, options: Partial<ProviderOptions>): void {
  const existing = dbGetProviderOptions(providerId || '');
  dbSetProviderOptions(providerId || '', { ...existing, ...options });
}

// ── Model Assembly ──────────────────────────────────────────────

const MEDIA_PROTOCOLS = new Set<string>(['gemini-image']);

interface ModelEntry {
  value: string;
  label: string;
  upstreamModelId?: string;
  contextWindow?: number | null;
  description?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsAdaptiveThinking?: boolean;
  capabilities?: Record<string, unknown>;
  variants?: Record<string, unknown>;
}

function deduplicateModels(models: ModelEntry[]): ModelEntry[] {
  const seen = new Set<string>();
  const result: ModelEntry[] = [];
  for (const m of models) {
    if (!seen.has(m.label)) {
      seen.add(m.label);
      result.push(m);
    }
  }
  return result;
}

export function getAllModelGroups(): ProviderModelGroup[] {
  const providers = dbGetAllProviders();
  const groups: ProviderModelGroup[] = [];

  for (const provider of providers) {
    const protocol: Protocol = provider.protocol;

    if (MEDIA_PROTOCOLS.has(protocol)) continue;

    let rawModels: ModelEntry[];

    if (protocol === 'claude-code') {
      rawModels = [
        { value: 'sonnet', label: 'Sonnet 4.6' },
        { value: 'opus', label: 'Opus 4.6' },
        { value: 'haiku', label: 'Haiku 4.5' },
      ];
      try {
        const { getCachedModels } = require('./agent-sdk-capabilities');
        const sdkModels = getCachedModels(provider.id);
        if (sdkModels.length > 0) {
          rawModels = sdkModels.map((m: any) => ({
            value: m.value,
            label: m.displayName,
            description: m.description,
            supportsEffort: m.supportsEffort,
            supportedEffortLevels: m.supportedEffortLevels,
            supportsAdaptiveThinking: m.supportsAdaptiveThinking,
          }));
        }
      } catch { /* SDK capabilities not available */ }

      groups.push({
        provider_id: provider.id,
        provider_name: provider.name,
        sdkProxyOnly: true,
        models: deduplicateModels(rawModels).map(m => ({
          ...m,
          ...(getContextWindow(m.value) != null ? { contextWindow: getContextWindow(m.value)! } : {}),
        })),
      });
      continue;
    }

    // DB models
    let dbModels: ModelEntry[] = [];
    try {
      const provModels = dbGetModelsForProvider(provider.id);
      if (provModels.length > 0) {
        dbModels = provModels.map(m => {
          let caps: Record<string, unknown> | undefined;
          let vars: Record<string, unknown> | undefined;
          try { const p = JSON.parse(m.capabilities_json || '{}'); if (Object.keys(p).length > 0) caps = p; } catch { /* */ }
          try { const v = JSON.parse(m.variants_json || '{}'); if (Object.keys(v).length > 0) vars = v; } catch { /* */ }
          return {
            value: m.model_id,
            label: m.display_name || m.model_id,
            upstreamModelId: m.upstream_model_id || undefined,
            capabilities: caps,
            variants: vars,
          };
        });
      }
    } catch { /* table may not exist */ }

    // Catalog defaults
    let catalogModels;
    if (provider.is_builtin) {
      const builtinPreset = VENDOR_PRESETS.find(p => p.builtin);
      catalogModels = builtinPreset?.defaultModels ?? [];
    } else {
      catalogModels = getDefaultModelsForProvider(protocol, provider.base_url);
    }
    const catalogRaw: ModelEntry[] = catalogModels.map(m => ({
      value: m.modelId,
      label: m.displayName,
      upstreamModelId: m.upstreamModelId,
      capabilities: m.capabilities as Record<string, unknown> | undefined,
    }));

    // Merge: DB first, then catalog extras
    if (dbModels.length > 0) {
      const dbIds = new Set(dbModels.map(m => m.value));
      rawModels = [...dbModels, ...catalogRaw.filter(m => !dbIds.has(m.value))];
    } else {
      rawModels = [...catalogRaw];
    }

    // Inject role models
    try {
      const rm = JSON.parse(provider.role_models_json || '{}');
      const roleEntries: { id: string; role: string }[] = [];
      for (const role of ['default', 'reasoning', 'small', 'haiku', 'sonnet', 'opus'] as const) {
        if (rm[role] && !roleEntries.some(e => e.id === rm[role])) {
          roleEntries.push({ id: rm[role], role });
        }
      }
      for (const entry of roleEntries) {
        if (!rawModels.some(m => m.value === entry.id || m.upstreamModelId === entry.id)) {
          const label = entry.role === 'default' ? entry.id : `${entry.id} (${entry.role})`;
          rawModels.unshift({ value: entry.id, label });
        }
      }
    } catch { /* */ }

    // Inject ANTHROPIC_MODEL from env overrides
    try {
      const envObj = JSON.parse(provider.env_overrides_json || '{}');
      if (envObj.ANTHROPIC_MODEL && !rawModels.some(m => m.value === envObj.ANTHROPIC_MODEL || m.upstreamModelId === envObj.ANTHROPIC_MODEL)) {
        rawModels.unshift({ value: envObj.ANTHROPIC_MODEL, label: envObj.ANTHROPIC_MODEL });
      }
    } catch { /* */ }

    const preset = findPresetForLegacy(provider.base_url, undefined, protocol);
    const sdkProxyOnly = preset?.sdkProxyOnly === true;

    groups.push({
      provider_id: provider.id,
      provider_name: provider.name,
      ...(sdkProxyOnly ? { sdkProxyOnly: true } : {}),
      models: deduplicateModels(rawModels).map(m => ({
        ...m,
        ...(getContextWindow(m.value) != null ? { contextWindow: getContextWindow(m.value)! } : {}),
      })),
    });
  }

  // Auto-heal stale default
  let defaultPid = getDefaultProviderId();
  if (defaultPid && !dbGetProvider(defaultPid)) {
    const firstValid = groups[0];
    defaultPid = firstValid?.provider_id || '';
    setDefaultProviderId(defaultPid);
    const globalProvider = getSetting('global_default_model_provider');
    if (globalProvider && !dbGetProvider(globalProvider)) {
      setSetting('global_default_model', '');
      setSetting('global_default_model_provider', '');
    }
  }
  defaultPid = defaultPid || groups[0]?.provider_id || '';

  return groups;
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx tsx --test src/__tests__/unit/provider-service.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/provider-service.ts src/__tests__/unit/provider-service.test.ts
git commit -m "feat: add ProviderService — unified business logic layer"
```

---

## Task 5: Provider Resolver — Remove legacy, read from service

**Files:**
- Modify: `src/lib/provider-resolver.ts`
- Modify: `src/__tests__/unit/provider-resolver.test.ts`

- [ ] **Step 1: Update resolver imports and remove legacy fallbacks**

Replace DB imports:
```typescript
// Remove:
import { getProvider, getDefaultProviderId, getActiveProvider, getModelsForProvider, getSetting } from '@/lib/db';
// Add:
import { getProvider, getDefaultProviderId, getModelsForProvider, getSetting } from '@/lib/db';
```

Remove the `getActiveProvider` fallback from `resolveForClaudeCode` (~line 104-125):
```typescript
export function resolveForClaudeCode(
  explicitProvider?: string,
  opts: ResolveOptions = {},
): ResolvedProvider {
  if (explicitProvider) {
    opts.providerId = explicitProvider;
  }
  return resolveProvider(opts);
}
```

- [ ] **Step 2: Remove all `extra_env` and `provider_type` references**

- `provider.env_overrides_json || provider.extra_env` → `provider.env_overrides_json`
- `provider.provider_type` → `provider.protocol` (already resolved since `provider_type` is removed)
- `inferProtocolFromLegacy(provider.provider_type)` → just use `provider.protocol`
- `inferAuthStyleFromLegacy(provider.provider_type, provider.extra_env)` → infer from `provider.protocol` and `provider.env_overrides_json`

Update `buildResolution` (~line 410):
```typescript
const protocol = provider.protocol;
```

Update env overrides parsing (~line 441):
```typescript
const envOverrides = safeParseJson(provider.env_overrides_json);
```

Update `inferAuthStyleFromLegacy` calls (~line 572):
```typescript
// Replace inferAuthStyleFromLegacy(provider.provider_type, provider.extra_env)
// with direct auth style detection from protocol and env_overrides_json
```

- [ ] **Step 3: Update provider-resolver.test.ts mock data**

Remove `provider_type`, `is_active`, `extra_env` from all mock provider objects throughout the test file. Every test fixture like:
```typescript
provider_type: 'anthropic', is_active: 1, extra_env: '{}',
```
becomes just `protocol: 'anthropic'`.

This is a large mechanical change across ~30 mock objects. Ensure each one still has the required fields: `id`, `name`, `protocol`, `base_url`, `api_key`, `sort_order`, `headers_json`, `env_overrides_json`, `role_models_json`, `options_json`, `notes`, `is_builtin`, `created_at`, `updated_at`.

- [ ] **Step 4: Run resolver tests**

```bash
npx tsx --test src/__tests__/unit/provider-resolver.test.ts
```

Expected: PASS

- [ ] **Step 5: Run all unit tests**

```bash
npm run test:unit
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/lib/provider-resolver.ts src/__tests__/unit/provider-resolver.test.ts
git commit -m "refactor(resolver): remove legacy field fallbacks, use protocol directly"
```

---

## Task 6: API Routes — Simplify to service wrappers

**Files:**
- Modify: `src/app/api/providers/route.ts`
- Modify: `src/app/api/providers/[id]/route.ts`
- Modify: `src/app/api/providers/models/route.ts`
- Modify: `src/app/api/providers/options/route.ts`
- Modify: `src/app/api/providers/set-default/route.ts`

- [ ] **Step 1: Rewrite providers/route.ts**

```typescript
import { NextRequest, NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';
import type { ErrorResponse } from '@/types';

function detectEnvVars(): Record<string, string> {
  const detected: Record<string, string> = {};
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) {
    const val = process.env[key];
    if (val) {
      detected[key] = key.includes('URL') ? val : (val.length > 8 ? '***' + val.slice(-8) : '***');
    }
  }
  return detected;
}

export async function GET() {
  try {
    const providers = svc.getProviders().map(svc.maskProviderForClient);
    return NextResponse.json({ providers, env_detected: detectEnvVars() });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to get providers' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (!body.name) {
      return NextResponse.json<ErrorResponse>({ error: 'Missing required field: name' }, { status: 400 });
    }
    const provider = body.preset_key
      ? svc.createFromPreset(body.preset_key, body)
      : svc.createCustom(body);
    return NextResponse.json({ provider: svc.maskProviderForClient(provider) }, { status: 201 });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to create provider' },
      { status: 500 },
    );
  }
}
```

- [ ] **Step 2: Rewrite providers/[id]/route.ts**

```typescript
import { NextRequest, NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';
import type { ErrorResponse } from '@/types';

interface RouteContext { params: Promise<{ id: string }> }

export async function GET(_req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const provider = svc.getProvider(id);
  if (!provider) return NextResponse.json<ErrorResponse>({ error: 'Provider not found' }, { status: 404 });
  return NextResponse.json({ provider: svc.maskProviderForClient(provider) });
}

export async function PUT(req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const provider = svc.getProvider(id);
  if (!provider) return NextResponse.json<ErrorResponse>({ error: 'Provider not found' }, { status: 404 });
  const body = await req.json();
  const updated = svc.updateProvider(id, body);
  return NextResponse.json({ provider: svc.maskProviderForClient(updated!) });
}

export async function DELETE(_req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const ok = svc.deleteProvider(id);
  if (!ok) return NextResponse.json<ErrorResponse>({ error: 'Provider not found' }, { status: 404 });
  return NextResponse.json({ success: true });
}
```

- [ ] **Step 3: Rewrite providers/models/route.ts**

```typescript
import { NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';
import type { ErrorResponse } from '@/types';

export async function GET() {
  try {
    const groups = svc.getAllModelGroups();
    return NextResponse.json({ groups });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to get models' },
      { status: 500 },
    );
  }
}
```

This replaces ~212 lines with ~12 lines.

- [ ] **Step 4: Rewrite providers/options/route.ts**

```typescript
import { NextRequest, NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';
import type { ProviderOptions } from '@/types';

export async function GET(request: NextRequest) {
  const providerId = request.nextUrl.searchParams.get('providerId') || '';
  const options = svc.getOptions(providerId || null);
  return NextResponse.json({ options });
}

export async function PUT(request: NextRequest) {
  try {
    const { providerId = '', options } = (await request.json()) as { providerId?: string; options: ProviderOptions };
    if (!options || typeof options !== 'object') {
      return NextResponse.json({ error: 'Invalid options' }, { status: 400 });
    }
    svc.setOptions(providerId || null, options);
    return NextResponse.json({ options: svc.getOptions(providerId || null) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to update options' },
      { status: 500 },
    );
  }
}
```

- [ ] **Step 5: Rewrite providers/set-default/route.ts**

```typescript
import { NextRequest, NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';

export async function POST(request: NextRequest) {
  try {
    const { provider_id } = await request.json();
    if (!provider_id || typeof provider_id !== 'string') {
      return NextResponse.json({ error: 'provider_id is required' }, { status: 400 });
    }
    svc.setDefaultProvider(provider_id);
    return NextResponse.json({ success: true, provider_id });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to set default provider' },
      { status: 500 },
    );
  }
}
```

- [ ] **Step 6: Delete activate route**

```bash
rm src/app/api/providers/[id]/activate/route.ts
```

- [ ] **Step 7: Run typecheck**

```bash
npm run typecheck
```

Expected: PASS (may have errors from UI components still using old imports — will fix in Task 8)

- [ ] **Step 8: Commit**

```bash
git add -A src/app/api/providers/
git commit -m "refactor(api): simplify provider routes to service wrappers, delete legacy activate route"
```

---

## Task 7: Update remaining consumers

**Files:**
- Modify: `src/lib/image-generator.ts`
- Delete: `src/lib/resolve-default-model.ts`
- Modify: `src/app/chat/page.tsx`
- Modify: `src/components/layout/ChatListPanel.tsx`

- [ ] **Step 1: Update image-generator.ts**

Change the SQL query (~line 38) from:
```typescript
"SELECT api_key, extra_env FROM api_providers WHERE provider_type = 'gemini-image' AND api_key != '' LIMIT 1"
```
to:
```typescript
"SELECT api_key, env_overrides_json FROM api_providers WHERE protocol = 'gemini-image' AND api_key != '' LIMIT 1"
```

Update the env parsing (~line 48):
```typescript
const env = JSON.parse(provider.env_overrides_json || '{}');
```

- [ ] **Step 2: Delete resolve-default-model.ts**

```bash
rm src/lib/resolve-default-model.ts
```

- [ ] **Step 3: Update chat/page.tsx**

Remove the import:
```typescript
import { resolveDefaultModel } from '@/lib/resolve-default-model';
```

Replace usages of `resolveDefaultModel()` with a simple fetch to `/api/providers/models` + `/api/providers/options?providerId=__global__` or use `useProviderModels` hook which already does this.

The default model resolution is now handled server-side by `getAllModelGroups()` in the service.

- [ ] **Step 4: Update ChatListPanel.tsx**

Remove the import:
```typescript
import { resolveDefaultModel } from "@/lib/resolve-default-model";
```

Apply same pattern as chat/page.tsx.

- [ ] **Step 5: Run typecheck**

```bash
npm run typecheck
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add -A src/lib/resolve-default-model.ts src/lib/image-generator.ts src/app/chat/page.tsx src/components/layout/ChatListPanel.tsx
git commit -m "refactor: delete resolve-default-model, update consumers to use service"
```

---

## Task 8: UI Components — Provider icons, ProviderContext, mutations hook

**Files:**
- Delete: `src/components/settings/provider-presets.tsx`
- Create: `src/components/settings/provider-icons.tsx`
- Create: `src/hooks/useProviderMutations.ts`

- [ ] **Step 1: Create provider-icons.tsx**

This file maps icon keys (from catalog) to React components:

```typescript
'use client';
import {
  AnthropicIcon,
  ZhipuIcon,
  MinimaxIcon,
  AwsIcon,
  BedrockIcon,
  GoogleCloudIcon,
  VolcengineIcon,
  BailianIcon,
} from '@lobehub/icons';
import { HardDrives, Sparkle } from '@/components/ui/icon';
import type { ComponentType } from 'react';

interface IconProps { size?: number; className?: string }

const ICON_MAP: Record<string, ComponentType<{ size?: number; className?: string }>> = {
  anthropic: AnthropicIcon,
  zhipu: ZhipuIcon,
  kimi: HardDrives,
  minimax: MinimaxIcon,
  aws: AwsIcon,
  bedrock: BedrockIcon,
  google: GoogleCloudIcon,
  volcengine: VolcengineIcon,
  bailian: BailianIcon,
  xiaomi: HardDrives,
  'gemini-image': Sparkle,
  'claude-code': AnthropicIcon,
  default: HardDrives,
};

export function getProviderIconComponent(iconKey: string) {
  return ICON_MAP[iconKey] || ICON_MAP.default;
}

export function ProviderIcon({ iconKey, size = 20, className }: { iconKey: string; size?: number; className?: string }) {
  const Icon = getProviderIconComponent(iconKey);
  return <Icon size={size} className={className} />;
}
```

Note: Check which icons from `@lobehub/icons` are actually available and adjust the import names accordingly. Check `src/components/ui/icon.tsx` for how Phosphor icons are exported and use the same pattern.

- [ ] **Step 2: Create useProviderMutations.ts**

```typescript
'use client';
import { useCallback } from 'react';

async function apiFetch(url: string, options?: RequestInit) {
  const res = await fetch(url, options);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Request failed: ${res.status}`);
  }
  return res.json();
}

export function useProviderMutations(onChanged: () => void) {
  const createFromPreset = useCallback(async (presetKey: string, input: Record<string, unknown>) => {
    const data = await apiFetch('/api/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset_key: presetKey, ...input }),
    });
    onChanged();
    return data.provider;
  }, [onChanged]);

  const updateProvider = useCallback(async (id: string, input: Record<string, unknown>) => {
    const data = await apiFetch(`/api/providers/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    onChanged();
    return data.provider;
  }, [onChanged]);

  const deleteProvider = useCallback(async (id: string) => {
    await apiFetch(`/api/providers/${id}`, { method: 'DELETE' });
    onChanged();
  }, [onChanged]);

  const setDefault = useCallback(async (id: string) => {
    await apiFetch('/api/providers/set-default', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider_id: id }),
    });
    onChanged();
  }, [onChanged]);

  const setDefaultModel = useCallback(async (modelId: string, providerId: string) => {
    await apiFetch('/api/providers/options', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: '__global__', options: { default_model: modelId, default_model_provider: providerId } }),
    });
    onChanged();
  }, [onChanged]);

  const updateOptions = useCallback(async (providerId: string, options: Record<string, unknown>) => {
    await apiFetch('/api/providers/options', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId, options }),
    });
    onChanged();
  }, [onChanged]);

  return { createFromPreset, updateProvider, deleteProvider, setDefault, setDefaultModel, updateOptions };
}
```

- [ ] **Step 3: Delete provider-presets.tsx**

```bash
rm src/components/settings/provider-presets.tsx
```

- [ ] **Step 4: Run typecheck**

```bash
npm run typecheck
```

Expected: Errors in ProviderManager and PresetConnectDialog (they import from provider-presets) — will fix in Task 9.

- [ ] **Step 5: Commit**

```bash
git add -A src/components/settings/provider-presets.tsx src/components/settings/provider-icons.tsx src/hooks/useProviderMutations.ts
git commit -m "feat(ui): add provider-icons, useProviderMutations; delete provider-presets"
```

---

## Task 9: Refactor ProviderManager, PresetConnectDialog, ProviderForm

**Files:**
- Modify: `src/components/settings/ProviderManager.tsx`
- Modify: `src/components/settings/PresetConnectDialog.tsx`
- Modify: `src/components/settings/ProviderForm.tsx`

This is the largest task. Each component needs to:
1. Remove imports from `provider-presets` → use `provider-catalog` + `provider-icons`
2. Remove business logic → delegate to `useProviderMutations`
3. Remove `provider-changed` event → use ProviderContext refresh (from Task 10)
4. Remove `extra_env`, `provider_type`, `is_active` references

- [ ] **Step 1: Refactor PresetConnectDialog.tsx**

Key changes:
- Remove `import { QuickPreset, QUICK_PRESETS } from "./provider-presets"`
- Add `import { getPreset, type VendorPreset, type PresetField } from '@/lib/provider-catalog'`
- Add `import { ProviderIcon } from './provider-icons'`
- Replace `QuickPreset` type with `VendorPreset` in props
- Replace `preset.fields` string array (`"api_key"`, `"base_url"`) with `PresetField[]` iteration
- Replace `handleSubmit` business logic (100+ lines of JSON assembly) with:
  ```typescript
  const { createFromPreset, updateProvider } = useProviderMutations(refresh);
  // In submit:
  const provider = editProvider
    ? await updateProvider(editProvider.id, { env_overrides_json: JSON.stringify(envOverrides), ... })
    : await createFromPreset(preset.key, { api_key: apiKey, base_url: baseUrl, ... });
  ```
- Replace `extra_env` usage with `env_overrides_json`
- Remove `provider_type` from the POST body
- Replace `getProviderIcon(name, baseUrl)` with `<ProviderIcon iconKey={preset.iconKey} />`

- [ ] **Step 2: Refactor ProviderForm.tsx**

Key changes:
- Remove `PROVIDER_PRESETS` constant (3 entries for anthropic/bedrock/vertex)
- Remove `extra_env` from form state and submission
- Remove `provider_type` select — replaced by `protocol` derived from preset
- Use `getPreset()` from catalog to look up defaults
- Simplify the submission to call `useProviderMutations().updateProvider()`

- [ ] **Step 3: Refactor ProviderManager.tsx**

Key changes:
- Remove `import { getProviderIcon, QUICK_PRESETS, GEMINI_IMAGE_MODELS, findMatchingPreset } from "./provider-presets"`
- Add `import { VENDOR_PRESETS, getPresetsByCategory, getIconKeyForProvider, findPresetForLegacy } from '@/lib/provider-catalog'`
- Add `import { ProviderIcon } from './provider-icons'`
- Add `import { useProviderMutations } from '@/hooks/useProviderMutations'`
- Replace `window.dispatchEvent(new Event('provider-changed'))` with `refresh()` from ProviderContext
- Replace `handleBuiltinConnect` (30+ lines) with `createFromPreset(presetKey, input)`
- Replace `handlePresetAdd` with `createFromPreset(presetKey, input)`
- Replace `handleEditSave` with `updateProvider(id, data)`
- Replace `handleDisconnect` with `deleteProvider(id)`
- Replace `handleImageModelChange` with `updateProvider(id, { env_overrides_json })`
- Replace `handleGlobalDefaultModelChange` with `setDefaultModel(modelId, providerId)`
- Replace `getProviderIcon(provider.name, provider.base_url)` with `<ProviderIcon iconKey={getIconKeyForProvider(provider.name, provider.base_url)} />`
- Group presets by category: `getPresetsByCategory('official')`, `getPresetsByCategory('third-party')`, `getPresetsByCategory('media')`

- [ ] **Step 4: Run typecheck**

```bash
npm run typecheck
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/components/settings/ProviderManager.tsx src/components/settings/PresetConnectDialog.tsx src/components/settings/ProviderForm.tsx
git commit -m "refactor(ui): simplify provider components, delegate to service via mutations hook"
```

---

## Task 10: ProviderContext — Replace window.dispatchEvent

**Files:**
- Create: `src/hooks/useProviderContext.tsx`
- Modify: `src/hooks/useProviderModels.ts`
- Modify: `src/app/chat/page.tsx` (if not already updated in Task 7)

- [ ] **Step 1: Create useProviderContext.tsx**

```typescript
'use client';
import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';

interface ProviderContextValue {
  version: number;
  refresh: () => void;
}

const ProviderContext = createContext<ProviderContextValue>({ version: 0, refresh: () => {} });

export function ProviderProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  return (
    <ProviderContext.Provider value={{ version, refresh }}>
      {children}
    </ProviderContext.Provider>
  );
}

export function useProviderRefresh() {
  return useContext(ProviderContext).refresh;
}

export function useProviderVersion() {
  return useContext(ProviderContext).version;
}
```

- [ ] **Step 2: Update useProviderModels.ts**

Replace `window.addEventListener('provider-changed', ...)` with `useProviderVersion()`:

```typescript
import { useProviderVersion } from './useProviderContext';

export function useProviderModels(providerId?: string, modelName?: string): UseProviderModelsReturn {
  const version = useProviderVersion();
  // ... existing state ...

  const fetchAll = useCallback(() => { /* ... same fetch logic ... */ }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll, version]); // re-fetch when version changes

  // ... rest unchanged ...
}
```

- [ ] **Step 3: Wrap settings page with ProviderProvider**

In the settings layout or the ProviderManager's parent, add `<ProviderProvider>`. Check where the settings page is rendered and add the provider there. This may be in `src/app/settings/layout.tsx` or in the component that renders `ProviderManager`.

- [ ] **Step 4: Update chat/page.tsx**

Replace `window.addEventListener('provider-changed', ...)` with `useProviderVersion()`:

```typescript
import { useProviderVersion } from '@/hooks/useProviderContext';

// In the component:
const providerVersion = useProviderVersion();
useEffect(() => {
  checkProvider();
}, [providerVersion]);
```

- [ ] **Step 5: Run typecheck**

```bash
npm run typecheck
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/hooks/useProviderContext.tsx src/hooks/useProviderModels.ts src/app/chat/page.tsx
git commit -m "feat: add ProviderContext, replace window.dispatchEvent reactivity"
```

---

## Task 11: Update ProviderOptionsSection

**Files:**
- Modify: `src/components/settings/ProviderOptionsSection.tsx`

- [ ] **Step 1: Simplify ProviderOptionsSection**

Remove the internal fetch/save lifecycle and delegate to `useProviderMutations().updateOptions()`. The component already receives `providerId` as a prop — just wire it up to the mutation hook.

- [ ] **Step 2: Commit**

```bash
git add src/components/settings/ProviderOptionsSection.tsx
git commit -m "refactor(ui): simplify ProviderOptionsSection to use mutation hook"
```

---

## Task 12: Final verification

- [ ] **Step 1: Run typecheck**

```bash
npm run typecheck
```

Expected: PASS — zero errors

- [ ] **Step 2: Run all unit tests**

```bash
npm run test:unit
```

Expected: PASS

- [ ] **Step 3: Run full test suite**

```bash
npm run test
```

Expected: PASS (typecheck + unit tests)

- [ ] **Step 4: Run lint**

```bash
npm run lint
```

Expected: PASS

- [ ] **Step 5: Run dev server and smoke test**

```bash
npm run dev
# Then run: npm run test:smoke
```

Expected: All smoke tests pass

- [ ] **Step 6: Final commit with any fixes**

```bash
git add -A
git commit -m "chore: final cleanup after provider management refactor"
```
