# Provider Management Refactor Design

**Date**: 2026-04-09
**Status**: Approved
**Scope**: Data model, service layer, preset unification, UI components, API routes

---

## Problem Statement

Provider management has accumulated technical debt across 6 dimensions:

1. **Data duplication** — Vendor presets defined 3 times: `provider-catalog.ts` (VENDOR_PRESETS), `provider-presets.tsx` (QUICK_PRESETS), `ProviderForm.tsx` (PROVIDER_PRESETS)
2. **Zombie fields** — `is_active` superseded by `default_provider_id`; `extra_env` superseded by `env_overrides_json`; `provider_type` superseded by `protocol`. All remain in DB + code.
3. **Scattered business logic** — "Create provider from preset" split across `PresetConnectDialog.handleSubmit` (100+ lines), `ProviderManager.handleBuiltinConnect`, and `POST /api/providers`
4. **Duplicated resolution** — Default model resolution implemented in `provider-resolver.ts` (server), `resolve-default-model.ts` (client), and `/api/providers/models` route independently
5. **Loose types** — `ApiProvider.protocol` is `string` instead of `Protocol`, requiring `as Protocol` casts everywhere
6. **Fragile reactivity** — Cross-component communication via `window.dispatchEvent('provider-changed')` — untyped, no payload, no cleanup guarantees

## Approach

**Service Layer + Single Preset Source** (方案 A). Introduce `ProviderService` as the sole business logic entry point. Unify all preset definitions into `provider-catalog.ts`. Clean legacy fields in a single DB migration. No new dependencies.

---

## Section 1: Data Model Cleanup

### DB Schema v7 Migration — `api_providers` table

| Action | Column | Reason |
|--------|--------|--------|
| DELETE | `is_active` | Replaced by `default_provider_id` setting |
| DELETE | `extra_env` | Replaced by `env_overrides_json` |
| DELETE | `provider_type` | Replaced by `protocol` |

Migration logic:
- `provider_type` → `protocol`: use existing `inferProtocolFromLegacy()`
- `extra_env` → `env_overrides_json`: merge via `JSON.parse(extra_env) → env_overrides_json` (skip if `env_overrides_json` already has data)

`provider_models` table: no changes.

### TypeScript Type — `ApiProvider`

```typescript
interface ApiProvider {
  id: string;
  name: string;
  protocol: Protocol;            // narrowed from string
  base_url: string | null;
  api_key: string | null;
  sort_order: number;
  headers_json: string | null;
  env_overrides_json: string | null;
  role_models_json: string | null;
  options_json: string | null;
  is_builtin: number;
  notes: string | null;
}
```

### Deleted DB Functions

- `getActiveProvider()` — use `getDefaultProviderId()` + `getProvider(id)`
- `activateProvider()` / `deactivateAllProviders()` — no longer needed

### Deleted API Route

- `POST /api/providers/[id]/activate` — operates on deleted `is_active` column

---

## Section 2: ProviderService

### New file: `src/lib/provider-service.ts`

Single entry point for all provider business logic. API routes and server-side consumers call service methods; UI components go through API routes.

#### Methods

**Query:**
- `getProviders(): ApiProvider[]` — list all, ordered by `sort_order`
- `getProvider(id: string): ApiProvider | null`
- `getProviderModels(providerId: string): ProviderModel[]`
- `getAllModelGroups(): ProviderModelGroup[]` — unified model assembly (moved from `/api/providers/models` route)
- `getDefaultModel(): ResolvedModel | null` — resolves global default model

**Mutation:**
- `createFromPreset(presetKey: string, input: CreateFromPresetInput): ApiProvider` — full preset→provider flow: lookup catalog → fill defaults → write DB → seed default models
- `createCustom(input: CreateProviderRequest): ApiProvider`
- `updateProvider(id: string, input: UpdateProviderRequest): ApiProvider`
- `deleteProvider(id: string): void` — includes auto-heal of default provider/model references

**Settings:**
- `setDefaultProvider(providerId: string): void`
- `setDefaultModel(modelId: string, providerId: string): void`
- `getOptions(providerId: string | null): ProviderOptions`
- `setOptions(providerId: string | null, options: Partial<ProviderOptions>): void`

**Utility:**
- `maskProviderForClient(provider: ApiProvider): ApiProvider` — masks API key for client delivery (replaces duplicated `maskApiKey()` in route files)

#### Design decisions

1. `createFromPreset` encapsulates the full preset→provider pipeline. Currently split across `PresetConnectDialog`, `ProviderManager`, and POST route.
2. `getAllModelGroups` unifies model assembly (currently 140 lines in the models route that duplicate `buildResolution()` in resolver).
3. Resolver (`provider-resolver.ts`) keeps its pure transformation logic (`resolveProvider`, `toClaudeCodeEnv`, `toAiSdkConfig`) but reads data from service instead of DB directly.
4. Service is a plain module (exported functions), not a class. Matches existing codebase patterns.

---

## Section 3: Single Preset Source

### Enhance `VendorPreset` in `provider-catalog.ts`

Add UI metadata fields currently stored in `provider-presets.tsx`:

```typescript
interface PresetField {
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

// VendorPreset additions:
interface VendorPreset {
  // ... all existing fields ...
  fields: PresetField[];    // moved from provider-presets.tsx QUICK_PRESETS
}
```

### File changes

| File | Action |
|------|--------|
| `provider-catalog.ts` | Merge `fields[]` from `QUICK_PRESETS`. Add `getProviderIconKey(name, baseUrl) → string` (returns icon key, not React component) |
| `provider-presets.tsx` | **DELETE**. All data now in catalog. |
| `ProviderForm.tsx` | Remove `PROVIDER_PRESETS` constant. Use `getPreset()` from catalog. |
| `provider-icons.ts` (new) | Static map: `iconKey → React component`. Used by UI components. |

### Icon decoupling

- Catalog stores `iconKey: string` (already has this)
- `provider-icons.ts` maps icon key to React component (`@lobehub/icons` or Phosphor)
- Catalog remains free of React dependencies — usable by service layer and API routes

---

## Section 4: Resolver Simplification

### Changes to `provider-resolver.ts`

- Data access changes from direct DB calls to `provider-service.ts` calls
- Pure transformation functions remain unchanged: `resolveProvider()`, `toClaudeCodeEnv()`, `toAiSdkConfig()`

### Delete `resolve-default-model.ts`

Client-side default model resolution re-implements server logic. Replace with:
- Client calls `GET /api/providers/models` (which uses `service.getAllModelGroups()`)
- Default model already computed server-side in `service.getDefaultModel()`
- `useProviderModels` hook reads the pre-computed default from API response

### `model-context.ts` enhancement

Read context window from catalog's `CatalogModel` capabilities instead of hardcoded map. Return `null` for third-party models without context window data (callers already handle null).

---

## Section 5: UI Component Refactor

### New component structure

```
src/components/settings/
├── ProviderManager.tsx         ~200 lines — orchestrates sub-components
│   ├── ProviderList.tsx        — connected provider list (from patterns layer)
│   ├── PresetGrid.tsx          — quick-add preset grid
│   └── DefaultModelSelector.tsx — global default model selector
├── PresetConnectDialog.tsx     ~150 lines — streamlined preset dialog
├── ProviderForm.tsx            ~150 lines — custom provider form
├── ProviderOptionsSection.tsx  — unchanged
├── provider-icons.ts           — icon key → React component map
src/hooks/
├── useProviderMutations.ts     — mutation hook (create/update/delete/setDefault)
├── useProviderModels.ts        — adapted to new API response shape
```

### Business logic migration

**PresetConnectDialog.handleSubmit** (currently 100+ lines of JSON assembly):
```typescript
// Before: UI manually assembles role_models, env_overrides, auth style
// After: call useProviderMutations().createFromPreset(presetKey, { apiKey, model, baseUrl, options })
```

**ProviderManager.handleBuiltinConnect** (currently 30+ lines):
```typescript
// After: call useProviderMutations().createFromPreset(presetKey, input)
```

### Reactivity: ProviderContext

Replace `window.dispatchEvent('provider-changed')` with React Context:

```typescript
const ProviderContext = createContext({ version: 0, refresh: () => {} });

function ProviderProvider({ children }) {
  const [version, setVersion] = useState(0);
  return (
    <ProviderContext.Provider value={{ version, refresh: () => setVersion(v => v + 1) }}>
      {children}
    </ProviderContext.Provider>
  );
}

function useProviders() {
  const { version } = useContext(ProviderContext);
  return useFetch('/api/providers', { deps: [version] });
}
```

Mutation hook calls `refresh()` after each operation. All consumers auto-refetch.

---

## Section 6: API Route Simplification

Every route becomes ~10-20 lines: parse request → validate → call service → return.

| Route | Method | Service call |
|-------|--------|-------------|
| `/api/providers` | GET | `service.getProviders()` → mask → json |
| `/api/providers` | POST | `service.createFromPreset()` or `service.createCustom()` |
| `/api/providers/[id]` | GET | `service.getProvider()` → mask → json |
| `/api/providers/[id]` | PUT | `service.updateProvider()` |
| `/api/providers/[id]` | DELETE | `service.deleteProvider()` |
| `/api/providers/set-default` | POST | `service.setDefaultProvider()` |
| `/api/providers/models` | GET | `service.getAllModelGroups()` |
| `/api/providers/options` | GET | `service.getOptions()` |
| `/api/providers/options` | PUT | `service.setOptions()` |

**Deleted routes:**
- `POST /api/providers/[id]/activate` — legacy `is_active` route

---

## Section 7: Impact and Risk

### Files touched (~20)

**New files:**
- `src/lib/provider-service.ts`
- `src/components/settings/provider-icons.ts`
- `src/components/settings/ProviderList.tsx`
- `src/components/settings/PresetGrid.tsx`
- `src/components/settings/DefaultModelSelector.tsx`
- `src/hooks/useProviderMutations.ts`

**Major rewrites:**
- `src/lib/provider-catalog.ts` — merge preset fields
- `src/lib/provider-resolver.ts` — read from service
- `src/lib/db.ts` — schema v7 migration, delete legacy functions
- `src/types/index.ts` — update ApiProvider type
- `src/components/settings/ProviderManager.tsx` — slim down
- `src/components/settings/PresetConnectDialog.tsx` — slim down
- `src/components/settings/ProviderForm.tsx` — slim down
- All 5 provider API routes — simplify
- `src/hooks/useProviderModels.ts` — adapt to new API

**Deleted files:**
- `src/components/settings/provider-presets.tsx`
- `src/lib/resolve-default-model.ts`
- `src/app/api/providers/[id]/activate/route.ts`

### Risks

1. **Schema v7 migration is irreversible** — `extra_env` → `env_overrides_json` merge and `provider_type` → `protocol` conversion must be tested on real data
2. **Built-in provider seed** — v7 migration must adapt to new schema (no `is_active`)
3. **Regression across paths** — Changes affect chat, bridge, onboarding, gallery. Full smoke test (`npm run test:smoke`) and manual verification required
4. **`maskApiKey` dedup** — Must ensure all API routes use service-level masking consistently
