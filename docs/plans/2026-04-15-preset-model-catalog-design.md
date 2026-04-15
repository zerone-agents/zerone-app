# Preset Model Catalog — GLM & Aliyun Add Provider Enhancement

Date: 2026-04-15

## Problem

When adding GLM (CN) or Aliyun Bailian providers via `PresetConnectDialog`, the preset models defined in `VENDOR_PRESETS` are invisible to the user. Models are silently seeded to the DB via `seedDefaultModels()`. Users cannot:
1. See which models will be available before connecting
2. Add custom model IDs that the provider supports but aren't in the preset catalog

## Design Decision

**Approach A selected**: Extend `PresetConnectDialog.tsx` directly with conditional rendering for GLM/Bailian presets. Rationale: minimal change surface, data already exists in catalog, YAGNI.

## UI Design

### Layout (GLM / Bailian only)

```
┌──────────────────────────────────────────────┐
│  [Icon] 连接 GLM (CN)                         │
│  智谱 GLM 编程套餐 — 中国区                      │
│                                               │
│  API 密钥                                     │
│  [••••••••••••••••••••••••]                    │
│                                               │
│  预设模型                                      │
│  ┌──────────────────────────────────────┐     │
│  │ GLM-4.7  GLM-5  GLM-4.5-Air         │     │
│  │ GLM-5-Turbo  GLM-5.1                │     │
│  └──────────────────────────────────────┘     │
│                                               │
│  ▼ 高级选项                                    │
│  ┌──────────────────────────────────────┐     │
│  │ 自定义模型                            │     │
│  │ ┌─────────────────────┐ [-]          │     │
│  │ │ model-id-1          │              │     │
│  │ └─────────────────────┘              │     │
│  │               [+ 添加自定义模型]        │     │
│  └──────────────────────────────────────┘     │
│                                               │
│              [取消]  [连接]                     │
└──────────────────────────────────────────────┘
```

### Interaction

- **Preset models**: Read-only badge list, rendered from `preset.defaultModels`. Each badge shows `displayName`.
- **Custom models**: In Advanced Options, dynamic multi-row input. Each row = model ID input + delete button. "Add Custom Model" button at bottom.
- **Edit mode**: Preset models still shown (read-only). Custom models populated from DB (non-preset entries in `provider_models`).
- **Condition**: `preset.key === 'glm-cn' || preset.key === 'bailian'`

## Data Flow

### Create Flow

1. User fills API Key → clicks Connect
2. `PresetConnectDialog` collects `custom_models: string[]`
3. `onSave(data)` passes `custom_models` field
4. `ProviderManager.handlePresetSave()` forwards to `mutations.createFromPreset(presetKey, data)`
5. `provider-service.ts` `createFromPreset()` calls `seedDefaultModels()`, then writes custom models to `provider_models` table
6. Each custom model: `{ modelId: input, displayName: input }`

### Edit Flow

1. Load existing custom models from DB `provider_models` (excluding preset `modelId`s)
2. Populate custom model input rows
3. On save, diff and upsert/delete as needed

### Preset vs Custom Distinction

No new DB column needed. A model is "preset" if its `model_id` exists in `preset.defaultModels[].modelId`; otherwise it's user-added.

### onSave Data Contract Change

```typescript
await onSave({
  name, protocol, base_url, api_key,
  role_models_json,
  headers_json, notes,
  custom_models: ['my-model-1', 'my-model-2'],  // NEW
});
```

## Files Changed

| File | Change |
|------|--------|
| `src/components/settings/PresetConnectDialog.tsx` | Add preset model read-only display + custom model dynamic inputs |
| `src/components/settings/ProviderManager.tsx` | Pass `custom_models` to `createFromPreset` |
| `src/hooks/useProviderMutations.ts` | `createFromPreset` method supports `custom_models` param |
| `src/lib/provider-service.ts` | `createFromPreset()` accepts and persists custom models |
| `src/app/api/providers/route.ts` | POST handler passes `custom_models` to service |
| `src/i18n/en.ts` | Add i18n keys |
| `src/i18n/zh.ts` | Add i18n keys |

### Files NOT Changed

- `provider-catalog.ts` — data already defined
- `db.ts` — table schema already supports this
- `provider-resolver.ts` — resolution logic unchanged

## i18n Keys

| Key | en | zh |
|-----|----|----|
| `provider.presetModels` | Preset Models | 预设模型 |
| `provider.customModels` | Custom Models | 自定义模型 |
| `provider.addCustomModel` | Add Custom Model | 添加自定义模型 |

## Styling

- Preset model badges: `inline-flex items-center rounded-md bg-muted px-2 py-1 text-xs font-medium`
- Custom model rows: standard Input + Button from `@/components/ui/*`
