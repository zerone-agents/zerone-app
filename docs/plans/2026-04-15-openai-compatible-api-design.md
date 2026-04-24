# OpenAI Compatible API Support — Design

Date: 2026-04-15

## Summary

Add support for OpenAI-compatible API providers (e.g. DeepSeek, Moonshot, Ollama, vLLM, One API, self-hosted gateways) by introducing a new `openai-thirdparty` vendor preset. The SDK (`@zerone-agent/open-agent-sdk`) already supports `apiType: 'openai-completions'`; the app layer only needs to correctly route protocol resolution and UI.

## Approach

**Option A (chosen):** New `openai-thirdparty` preset, symmetric to existing `anthropic-thirdparty`.

Alternatives considered:
- B: Merge anthropic/openai thirdparty into single "Custom API" preset — rejected due to auth style difference and UI complexity.
- C: Enhance `ProviderForm` for custom OpenAI — rejected because preset flow provides better UX (icon, description, controlled fields).

## Design Details

### 1. Provider Catalog (`src/lib/provider-catalog.ts`)

New preset:

```typescript
{
  key: 'openai-thirdparty',
  name: 'OpenAI Compatible API',
  description: 'OpenAI-compatible API — provide URL and Key',
  descriptionZh: 'OpenAI 兼容 API — 填写地址和密钥',
  protocol: 'openai',
  authStyle: 'auth_token',       // Authorization: Bearer header
  baseUrl: '',
  defaultModels: [],             // user manually enters model IDs
  fields: [
    { key: 'name', label: 'Name', labelZh: '名称', type: 'text', required: true },
    { key: 'base_url', label: 'Base URL', labelZh: '基础 URL', type: 'text',
      placeholder: 'https://api.openai.com/v1', placeholderZh: 'https://api.openai.com/v1' },
    { key: 'api_key', label: 'API Key', labelZh: 'API 密钥', type: 'password', required: true, secret: true },
  ],
  iconKey: 'openai',
}
```

`getIconKeyForProvider()`: add `openai` pattern match.

### 2. Provider Resolver (`src/lib/provider-resolver.ts`)

Line 215: replace hardcoded `'anthropic-messages'` with dynamic protocol-based selection:

```typescript
const apiType = protocol === 'openai' ? 'openai-completions' : 'anthropic-messages';
```

`inferAuthStyleFromProvider()`: for providers without a preset key but with `protocol === 'openai'`, default to `'auth_token'`.

### 3. Provider Icons (`src/components/settings/provider-icons.tsx`)

Add `openai` → `OpenAI` from `@lobehub/icons/es/OpenAI` (confirmed available).

### 4. PresetConnectDialog (`src/components/settings/PresetConnectDialog.tsx`)

Line 78: extend `showModelCatalog` to include `'openai-thirdparty'` so users can manually enter model IDs.

### 5. ProviderManager (`src/components/settings/ProviderManager.tsx`)

Lines 305-310: extend `showThinkingOptions` to apply for all connected providers (not just `api.anthropic.com`).

### 6. No Changes Required

- **Database schema** — `protocol` column already stores text, `'openai'` is valid.
- **API routes** — provider CRUD is protocol-agnostic.
- **agent-client.ts** — already passes `resolved.apiType` to SDK; SDK handles transport.
- **Types** — `Protocol`, `AuthStyle`, `apiType` union already include openai variants.
- **i18n** — no new keys needed; preset `name`/`description`/`descriptionZh` are inline.
- **Hooks** — `useProviderMutations`, `useProviderModels` are generic.

## Files Changed

| File | Change |
|------|--------|
| `src/lib/provider-catalog.ts` | New preset + icon pattern |
| `src/lib/provider-resolver.ts` | Dynamic apiType + authStyle fallback |
| `src/components/settings/provider-icons.tsx` | OpenAI icon |
| `src/components/settings/PresetConnectDialog.tsx` | showModelCatalog condition |
| `src/components/settings/ProviderManager.tsx` | showThinkingOptions condition |

## User Flow

1. User opens Settings → Provider Manager
2. Sees "OpenAI Compatible API" in the "Chat Providers" section with OpenAI icon
3. Clicks "Connect" → PresetConnectDialog opens
4. Fills in: Name (e.g. "DeepSeek"), Base URL (e.g. `https://api.deepseek.com/v1`), API Key
5. Optionally enters custom model IDs (e.g. `deepseek-chat`, `deepseek-reasoner`)
6. Saves → provider record created with `protocol: 'openai'`
7. When chatting, resolver detects `protocol === 'openai'` → sets `apiType: 'openai-completions'`
8. SDK sends requests using OpenAI chat/completions format with `Authorization: Bearer <key>`
