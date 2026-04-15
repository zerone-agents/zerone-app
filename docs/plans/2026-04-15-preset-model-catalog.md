# Preset Model Catalog — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Show preset models and support custom model input when adding GLM (CN) or Aliyun Bailian providers.

**Architecture:** Extend `PresetConnectDialog.tsx` with conditional rendering for GLM/Bailian presets. Add `custom_models` field to the data pipeline (dialog → mutations → API route → service → DB). No schema changes needed — `provider_models` table already supports arbitrary model entries.

**Tech Stack:** React, TypeScript, Tailwind CSS, SQLite (better-sqlite3)

**Design doc:** `docs/plans/2026-04-15-preset-model-catalog-design.md`

---

### Task 1: Add i18n keys

**Files:**
- Modify: `src/i18n/en.ts` (after line 158)
- Modify: `src/i18n/zh.ts` (after line 155)

**Step 1: Add English translations**

In `src/i18n/en.ts`, after the `'provider.defaultProviders'` line, add:

```typescript
  'provider.presetModels': 'Preset Models',
  'provider.customModels': 'Custom Models',
  'provider.addCustomModel': 'Add Custom Model',
  'provider.customModelPlaceholder': 'model-id',
```

**Step 2: Add Chinese translations**

In `src/i18n/zh.ts`, after the `'provider.defaultProviders'` line, add:

```typescript
  'provider.presetModels': '预设模型',
  'provider.customModels': '自定义模型',
  'provider.addCustomModel': '添加自定义模型',
  'provider.customModelPlaceholder': '模型 ID',
```

**Step 3: Verify typecheck passes**

Run: `npx tsc --noEmit`
Expected: PASS (no new type errors)

**Step 4: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat(i18n): add preset/custom model translation keys"
```

---

### Task 2: Update provider-service to accept custom models

**Files:**
- Modify: `src/lib/provider-service.ts`

**Step 1: Extend CreateFromPresetInput interface**

In `src/lib/provider-service.ts`, add `custom_models` to the `CreateFromPresetInput` interface (line 88-93):

```typescript
export interface CreateFromPresetInput {
  api_key?: string;
  base_url?: string;
  role_models_json?: string;
  options_json?: string;
  custom_models?: string[];
}
```

**Step 2: Update createFromPreset function**

In the `createFromPreset` function (line 95-129), after the `seedDefaultModels` call (line 126), add logic to persist custom models. Replace lines 124-128 with:

```typescript
  if (preset.defaultModels.length > 0) {
    seedDefaultModels(provider.id, preset.defaultModels);
  }

  if (input.custom_models && input.custom_models.length > 0) {
    const startOrder = preset.defaultModels.length;
    for (let i = 0; i < input.custom_models.length; i++) {
      const modelId = input.custom_models[i].trim();
      if (!modelId) continue;
      upsertProviderModel({
        provider_id: provider.id,
        model_id: modelId,
        display_name: modelId,
        sort_order: startOrder + i,
      });
    }
  }
```

**Step 3: Verify typecheck**

Run: `npx tsc --noEmit`
Expected: PASS

**Step 4: Run unit tests**

Run: `npx tsx --test src/__tests__/unit/provider-resolver.test.ts`
Expected: PASS (no regressions)

**Step 5: Commit**

```bash
git add src/lib/provider-service.ts
git commit -m "feat(provider-service): support custom_models in createFromPreset"
```

---

### Task 3: Update API route to pass custom_models through

**Files:**
- Modify: `src/app/api/providers/route.ts`

**Step 1: No code change needed**

The POST handler (line 28-29) already passes the full `body` to `svc.createFromPreset(body.preset_key, body)`. Since `body` includes `custom_models` from the frontend request, and the service's `CreateFromPresetInput` now has that field, it flows through automatically.

**Step 2: Verify by reading the code**

Confirm in `src/app/api/providers/route.ts:28-29`:
```typescript
const provider = body.preset_key
      ? svc.createFromPreset(body.preset_key, body)
      : svc.createCustom(body);
```

This already works — `body` contains `custom_models` and `CreateFromPresetInput` accepts it.

**No commit needed** — this is a verification step.

---

### Task 4: Add preset model catalog display to PresetConnectDialog

**Files:**
- Modify: `src/components/settings/PresetConnectDialog.tsx`

**Step 1: Add custom models state**

After the existing state declarations (after line 76, `const [showAdvanced, setShowAdvanced] = useState(false);`), add:

```typescript
  const [customModels, setCustomModels] = useState<string[]>([]);
  const showModelCatalog = preset?.key === 'glm-cn' || preset?.key === 'bailian';
```

**Step 2: Initialize custom models state in useEffect**

In the `useEffect` that initializes form state (line 81-129):

In the edit branch (inside `if (isEdit && editProvider)`, after `setShowAdvanced(...)` on line 114), add:

```typescript
      const existingModels = (() => {
        try {
          const presetModelIds = new Set((preset?.defaultModels ?? []).map(m => m.modelId));
          const allModels = JSON.parse(editProvider.role_models_json || '{}');
          const custom: string[] = [];
          if (allModels._custom_models && Array.isArray(allModels._custom_models)) {
            for (const m of allModels._custom_models) {
              if (typeof m === 'string') custom.push(m);
            }
          }
          return custom;
        } catch { return []; }
      })();
      setCustomModels(existingModels);
```

In the else branch (new provider, after `setShowAdvanced(false)` on line 127), add:

```typescript
      setCustomModels([]);
```

**Step 3: Add custom models to handleSubmit**

In the `handleSubmit` function (line 133-206), after the role models JSON processing and before `setSaving(true)` (line 189), modify the `await onSave(...)` call to include `custom_models`:

Find the `await onSave({` block (line 191-199) and replace it with:

```typescript
      await onSave({
        name: name.trim() || preset.name,
        protocol: preset.protocol,
        base_url: baseUrl.trim(),
        api_key: apiKey,
        role_models_json: showModelCatalog && customModels.length > 0
          ? (() => {
              const existing = (() => { try { return JSON.parse(roleModelsJson); } catch { return {}; } })();
              return JSON.stringify({ ...existing, _custom_models: customModels });
            })()
          : roleModelsJson,
        headers_json: isEdit ? headersJson.trim() || "{}" : undefined,
        notes: isEdit ? notes.trim() : "",
        ...(showModelCatalog && customModels.length > 0 ? { custom_models: customModels } : {}),
      });
```

**Step 4: Add preset models display UI**

After the API key field section (after the closing `</div>` of the `hasField("api_key")` block, around line 312) and before the Advanced Options button (line 331), add:

```tsx
            {showModelCatalog && preset.defaultModels.length > 0 && (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">{t('provider.presetModels' as TranslationKey)}</Label>
                <div className="flex flex-wrap gap-1.5">
                  {preset.defaultModels.map(m => (
                    <span
                      key={m.modelId}
                      className="inline-flex items-center rounded-md bg-muted px-2 py-1 text-xs font-medium"
                    >
                      {m.displayName}
                    </span>
                  ))}
                </div>
              </div>
            )}
```

**Step 5: Add custom models input in Advanced Options**

Inside the `{showAdvanced && (` block (line 341), after the model mapping section and before the `{isEdit && (` block (line 379), add:

```tsx
                {showModelCatalog && (
                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">{t('provider.customModels' as TranslationKey)}</Label>
                    <div className="space-y-2">
                      {customModels.map((model, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <Input
                            value={model}
                            onChange={(e) => {
                              const next = [...customModels];
                              next[idx] = e.target.value;
                              setCustomModels(next);
                            }}
                            placeholder={t('provider.customModelPlaceholder' as TranslationKey)}
                            className="text-sm font-mono h-8"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => {
                              setCustomModels(customModels.filter((_, i) => i !== idx));
                            }}
                          >
                            <span className="text-xs text-muted-foreground">✕</span>
                          </Button>
                        </div>
                      ))}
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-xs text-muted-foreground"
                        onClick={() => setCustomModels([...customModels, ''])}
                      >
                        + {t('provider.addCustomModel' as TranslationKey)}
                      </Button>
                    </div>
                  </div>
                )}
```

**Step 6: Auto-expand Advanced Options if custom models exist**

In the useEffect initialization, for the edit branch, update the `setShowAdvanced` call to also check for custom models. Find line 114:

```typescript
      setShowAdvanced(hasModelMapping || !!hasHeaders || hasNotes);
```

Change to:

```typescript
      setShowAdvanced(hasModelMapping || !!hasHeaders || hasNotes || existingModels.length > 0);
```

**Step 7: Verify typecheck**

Run: `npx tsc --noEmit`
Expected: PASS

**Step 8: Run lint**

Run: `npm run lint`
Expected: PASS

**Step 9: Commit**

```bash
git add src/components/settings/PresetConnectDialog.tsx
git commit -m "feat(preset-dialog): show preset models and custom model input for GLM/Bailian"
```

---

### Task 5: End-to-end verification

**Step 1: Run full test suite**

Run: `npm run test`
Expected: typecheck + unit tests PASS

**Step 2: Run lint**

Run: `npm run lint && npm run lint:colors`
Expected: PASS

**Step 3: Manual verification (optional, requires dev server)**

1. Run `npm run dev`
2. Open settings → Provider section
3. Click "+ Connect" on GLM (CN)
4. Verify: preset models shown as read-only badges
5. Expand Advanced Options → verify custom model input works
6. Add custom model → click Connect → verify provider created
7. Edit the provider → verify custom models are preserved

**Step 4: Final commit if any fixes needed**

```bash
git add -A
git commit -m "fix: address review findings from e2e verification"
```
