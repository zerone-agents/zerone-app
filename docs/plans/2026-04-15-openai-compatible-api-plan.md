# OpenAI Compatible API Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add `openai-thirdparty` vendor preset so users can connect any OpenAI-compatible API endpoint (DeepSeek, Ollama, self-hosted gateways, etc.).

**Architecture:** New preset in `VENDOR_PRESETS` with `protocol: 'openai'` + `authStyle: 'auth_token'`. The provider resolver dynamically selects `apiType` based on protocol. SDK (`@zerone-agent/open-agent-sdk`) already handles `openai-completions` transport.

**Tech Stack:** TypeScript, node:test, React (UI components), @lobehub/icons

---

### Task 1: Add openai-thirdparty preset to provider catalog

**Files:**
- Modify: `src/lib/provider-catalog.ts:81-167` (VENDOR_PRESETS array)
- Modify: `src/lib/provider-catalog.ts:182-198` (getIconKeyForProvider)
- Test: `src/__tests__/unit/provider-resolver.test.ts`

**Step 1: Write the failing test**

Add to `src/__tests__/unit/provider-resolver.test.ts` inside the `VENDOR_PRESETS` describe block, after the `anthropic-thirdparty` test:

```typescript
it('openai-thirdparty preset uses openai protocol', () => {
  const preset = VENDOR_PRESETS.find(p => p.key === 'openai-thirdparty');
  assert.ok(preset, 'openai-thirdparty preset not found');
  assert.equal(preset.protocol, 'openai');
  assert.equal(preset.authStyle, 'auth_token');
  assert.equal(preset.iconKey, 'openai');
  assert.equal(preset.defaultModels.length, 0);
  assert.ok(preset.fields.length >= 2, 'should have at least name and api_key fields');
});
```

**Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/provider-resolver.test.ts`
Expected: FAIL — "openai-thirdparty preset not found"

**Step 3: Add the preset**

In `src/lib/provider-catalog.ts`, after the `bailian` preset block (line 167, before `];`), insert:

```typescript
  // ── OpenAI Compatible (generic) ──
  {
    key: 'openai-thirdparty',
    name: 'OpenAI Compatible API',
    description: 'OpenAI-compatible API — provide URL and Key',
    descriptionZh: 'OpenAI 兼容 API — 填写地址和密钥',
    protocol: 'openai',
    authStyle: 'auth_token',
    baseUrl: '',
    defaultModels: [],
    fields: [
      { key: 'name', label: 'Name', labelZh: '名称', type: 'text', required: true },
      { key: 'base_url', label: 'Base URL', labelZh: '基础 URL', type: 'text', placeholder: 'https://api.openai.com/v1', placeholderZh: 'https://api.openai.com/v1' },
      { key: 'api_key', label: 'API Key', labelZh: 'API 密钥', type: 'password', required: true, secret: true },
    ],
    iconKey: 'openai',
  },
```

In `getIconKeyForProvider` (line 196, before `return 'default'`), add:

```typescript
  if (lower.includes('openai')) return 'openai';
```

**Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/provider-resolver.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/provider-catalog.ts src/__tests__/unit/provider-resolver.test.ts
git commit -m "feat: add openai-thirdparty vendor preset"
```

---

### Task 2: Dynamic apiType resolution in provider resolver

**Files:**
- Modify: `src/lib/provider-resolver.ts:215` (hardcoded apiType)
- Modify: `src/lib/provider-resolver.ts:231-237` (inferAuthStyleFromProvider)
- Test: `src/__tests__/unit/provider-resolver.test.ts`

**Step 1: Write the failing test**

Add a new describe block at the end of `src/__tests__/unit/provider-resolver.test.ts`:

```typescript
describe('OpenAI Protocol Resolution', () => {
  let savedModel: string | null | undefined;
  let savedProvider: string | null | undefined;

  const setup = () => {
    savedModel = getSetting('global_default_model');
    savedProvider = getSetting('global_default_model_provider');
    setSetting('builtin_provider_dismissed', '1');
    for (const p of getAllProviders()) deleteProvider(p.id);
  };
  const teardown = () => {
    setSetting('global_default_model', savedModel || '');
    setSetting('global_default_model_provider', savedProvider || '');
  };

  it('resolves openai protocol to openai-completions apiType', () => {
    setup();
    const provider = createProvider({
      name: '__test_openai__',
      protocol: 'openai',
      base_url: 'https://api.deepseek.com/v1',
      api_key: 'sk-test-key',
      preset_key: 'openai-thirdparty',
    });
    try {
      const resolved = resolveProvider({ providerId: provider.id });
      assert.equal(resolved.apiType, 'openai-completions');
      assert.equal(resolved.protocol, 'openai');
      assert.equal(resolved.authStyle, 'auth_token');
    } finally {
      deleteProvider(provider.id);
      teardown();
    }
  });

  it('resolves anthropic protocol to anthropic-messages apiType', () => {
    setup();
    const provider = createProvider({
      name: '__test_anthropic__',
      protocol: 'anthropic',
      base_url: 'https://api.anthropic.com',
      api_key: 'sk-ant-test',
    });
    try {
      const resolved = resolveProvider({ providerId: provider.id });
      assert.equal(resolved.apiType, 'anthropic-messages');
      assert.equal(resolved.protocol, 'anthropic');
    } finally {
      deleteProvider(provider.id);
      teardown();
    }
  });

  it('openai provider without preset_key defaults to auth_token authStyle', () => {
    setup();
    const provider = createProvider({
      name: '__test_openai_custom__',
      protocol: 'openai',
      base_url: 'https://custom.api.com/v1',
      api_key: 'test-key',
    });
    try {
      const resolved = resolveProvider({ providerId: provider.id });
      assert.equal(resolved.apiType, 'openai-completions');
      assert.equal(resolved.authStyle, 'auth_token');
    } finally {
      deleteProvider(provider.id);
      teardown();
    }
  });
});
```

**Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/provider-resolver.test.ts`
Expected: FAIL — "openai-completions" assertion fails (still returns "anthropic-messages")

**Step 3: Implement dynamic apiType**

In `src/lib/provider-resolver.ts`, line 215, replace:

```typescript
const apiType: 'anthropic-messages' | 'openai-completions' = 'anthropic-messages';
```

With:

```typescript
const apiType: 'anthropic-messages' | 'openai-completions' = protocol === 'openai' ? 'openai-completions' : 'anthropic-messages';
```

In `inferAuthStyleFromProvider` (line 231-237), replace the function:

```typescript
function inferAuthStyleFromProvider(provider: ApiProvider): AuthStyle {
  if (provider.preset_key) {
    const preset = getPreset(provider.preset_key);
    if (preset) return preset.authStyle;
  }
  if ((provider.protocol as Protocol) === 'openai') return 'auth_token';
  return 'api_key';
}
```

**Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/provider-resolver.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/provider-resolver.ts src/__tests__/unit/provider-resolver.test.ts
git commit -m "feat: dynamic apiType resolution based on provider protocol"
```

---

### Task 3: Add OpenAI icon to provider icons

**Files:**
- Modify: `src/components/settings/provider-icons.tsx`

**Step 1: Add the import and icon map entry**

In `src/components/settings/provider-icons.tsx`, add the import after line 5:

```typescript
import OpenAI from '@lobehub/icons/es/OpenAI';
```

In `ICON_MAP` (line 16), add entry after `xiaomi`:

```typescript
  openai: OpenAI,
```

**Step 2: Verify build**

Run: `npm run typecheck`
Expected: PASS (no type errors)

**Step 3: Commit**

```bash
git add src/components/settings/provider-icons.tsx
git commit -m "feat: add OpenAI icon to provider icon map"
```

---

### Task 4: Enable model catalog for openai-thirdparty in PresetConnectDialog

**Files:**
- Modify: `src/components/settings/PresetConnectDialog.tsx:78`

**Step 1: Update showModelCatalog condition**

In `src/components/settings/PresetConnectDialog.tsx`, line 78, change:

```typescript
const showModelCatalog = preset?.key === 'glm-cn' || preset?.key === 'bailian' || preset?.key === 'anthropic-thirdparty';
```

To:

```typescript
const showModelCatalog = preset?.key === 'glm-cn' || preset?.key === 'bailian' || preset?.key === 'anthropic-thirdparty' || preset?.key === 'openai-thirdparty';
```

**Step 2: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/settings/PresetConnectDialog.tsx
git commit -m "feat: enable model catalog for openai-thirdparty preset"
```

---

### Task 5: Extend ProviderOptionsSection visibility in ProviderManager

**Files:**
- Modify: `src/components/settings/ProviderManager.tsx:305-310`

**Step 1: Update showThinkingOptions condition**

In `src/components/settings/ProviderManager.tsx`, lines 305-310, change:

```typescript
{provider.base_url === 'https://api.anthropic.com' && (
  <ProviderOptionsSection
    providerId={provider.id}
    showThinkingOptions
  />
)}
```

To:

```typescript
{provider.api_key && (
  <ProviderOptionsSection
    providerId={provider.id}
    showThinkingOptions
  />
)}
```

This shows thinking options for any provider with credentials configured (not just Anthropic's official URL).

**Step 2: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/components/settings/ProviderManager.tsx
git commit -m "feat: show thinking options for all providers with credentials"
```

---

### Task 6: Final verification

**Step 1: Run full test suite**

Run: `npm run test`
Expected: PASS (typecheck + all unit tests)

**Step 2: Run lint**

Run: `npm run lint`
Expected: PASS

**Step 3: Run lint:colors**

Run: `npm run lint:colors`
Expected: PASS

**Step 4: Visual verification (manual)**

Start dev server (`npm run dev`), open Settings → Provider Manager, verify:
- "OpenAI Compatible API" appears in "Chat Providers" section with OpenAI icon
- Click "Connect" → dialog opens with Name, Base URL, API Key fields
- Base URL placeholder shows `https://api.openai.com/v1`
- Custom model input section is visible
