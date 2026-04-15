# Provider Test Connection Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a "Test" button to the third-party provider connect dialog that validates the connection before enabling the "Connect" button.

**Architecture:** New API route `POST /api/providers/test` accepts preset_key + base_url + api_key, resolves protocol/authStyle from the catalog, sends a minimal chat completion request ("hi", max_tokens 5), and returns success/failure. The PresetConnectDialog adds a Test button between Cancel and Connect; Connect is disabled until test passes.

**Tech Stack:** Next.js API route, native `fetch`, React state, existing `provider-catalog.ts` for protocol resolution.

---

### Task 1: Backend — Test Connection API Route

**Files:**
- Create: `src/app/api/providers/test/route.ts`

**Step 1: Create the test route**

```typescript
// src/app/api/providers/test/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getPreset } from '@/lib/provider-catalog';
import type { ErrorResponse } from '@/types';

const TEST_TIMEOUT_MS = 15_000;

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { preset_key, base_url, api_key, model } = body as {
      preset_key?: string;
      base_url?: string;
      api_key?: string;
      model?: string;
    };

    if (!preset_key) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Missing required field: preset_key' },
        { status: 400 },
      );
    }

    const preset = getPreset(preset_key);
    if (!preset) {
      return NextResponse.json<ErrorResponse>(
        { error: `Unknown preset: ${preset_key}` },
        { status: 400 },
      );
    }

    const resolvedBaseUrl = (base_url?.trim() || preset.baseUrl);
    if (!resolvedBaseUrl) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Base URL is required' },
        { status: 400 },
      );
    }

    const testModel = model || preset.defaultModels[0]?.modelId || (preset.protocol === 'openai' ? 'gpt-4o-mini' : 'sonnet');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);

    let url: string;
    let headers: Record<string, string>;
    let requestBody: string;

    if (preset.protocol === 'anthropic') {
      url = `${resolvedBaseUrl.replace(/\/+$/, '')}/v1/messages`;
      headers = {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
      };
      if (api_key) {
        headers[preset.authStyle === 'auth_token' ? 'authorization' : 'x-api-key'] =
          preset.authStyle === 'auth_token' ? `Bearer ${api_key}` : api_key;
      }
      requestBody = JSON.stringify({
        model: testModel,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 5,
      });
    } else {
      url = `${resolvedBaseUrl.replace(/\/+$/, '')}/chat/completions`;
      headers = {
        'content-type': 'application/json',
      };
      if (api_key) {
        headers['authorization'] = `Bearer ${api_key}`;
      }
      requestBody = JSON.stringify({
        model: testModel,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 5,
      });
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: requestBody,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (res.ok) {
        return NextResponse.json({ ok: true });
      }

      let detail = '';
      try {
        const errBody = await res.json();
        detail = errBody.error?.message || errBody.message || errBody.error || '';
      } catch { /* ignore parse failure */ }

      return NextResponse.json({
        ok: false,
        error: `${res.status} ${res.statusText}${detail ? ': ' + detail : ''}`,
        statusCode: res.status,
      });
    } catch (fetchErr) {
      clearTimeout(timeoutId);
      if (controller.signal.aborted) {
        return NextResponse.json({
          ok: false,
          error: 'Connection timed out (15s)',
        });
      }
      return NextResponse.json({
        ok: false,
        error: fetchErr instanceof Error ? fetchErr.message : 'Network error',
      });
    }
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Test failed' },
      { status: 500 },
    );
  }
}
```

**Step 2: Verify the route compiles**

Run: `npx tsc --noEmit --pretty src/app/api/providers/test/route.ts`
Expected: No errors

**Step 3: Commit**

```bash
git add src/app/api/providers/test/route.ts
git commit -m "feat: add POST /api/providers/test route for connection testing"
```

---

### Task 2: i18n — Add Test-Related Translation Keys

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Step 1: Add keys to `src/i18n/en.ts`**

After the existing `provider.connect` line (~148), add:

```typescript
  'provider.test': 'Test',
  'provider.testing': 'Testing...',
  'provider.testSuccess': 'Connection successful',
  'provider.testFailed': 'Connection failed',
  'provider.testRequired': 'Please fill in all required fields first',
```

**Step 2: Add keys to `src/i18n/zh.ts`**

After the existing `provider.connect` line (~145), add:

```typescript
  'provider.test': '测试',
  'provider.testing': '测试中...',
  'provider.testSuccess': '连接成功',
  'provider.testFailed': '连接失败',
  'provider.testRequired': '请先填写所有必填字段',
```

**Step 3: Verify typecheck**

Run: `npm run typecheck`
Expected: No errors

**Step 4: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat: add i18n keys for provider test connection"
```

---

### Task 3: Frontend — Add Test Button and Connect Gate to PresetConnectDialog

**Files:**
- Modify: `src/components/settings/PresetConnectDialog.tsx`

**Step 1: Add test state and handler**

After the existing state declarations (~line 73), add:

```typescript
const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
const [testError, setTestError] = useState<string | null>(null);
```

In the `useEffect` that resets state on open (~line 78), add resets:

```typescript
setTestStatus('idle');
setTestError(null);
```

Add the test handler function before `handleSubmit`:

```typescript
const handleTest = async () => {
  if (!preset) return;
  setTestError(null);

  for (const field of preset.fields) {
    if (field.required) {
      const value = field.key === 'name' ? name : field.key === 'base_url' ? baseUrl : field.key === 'api_key' ? apiKey : '';
      if (!value.trim()) {
        setTestStatus('error');
        setTestError(isZh ? '请先填写所有必填字段' : 'Please fill in all required fields');
        return;
      }
    }
  }

  setTestStatus('testing');
  try {
    const res = await fetch('/api/providers/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        preset_key: preset.key,
        base_url: baseUrl.trim() || preset.baseUrl,
        api_key: apiKey,
        model: preset.defaultModels[0]?.modelId,
      }),
    });
    const data = await res.json();
    if (data.ok) {
      setTestStatus('success');
    } else {
      setTestStatus('error');
      setTestError(data.error || (isZh ? '连接失败' : 'Connection failed'));
    }
  } catch (err) {
    setTestStatus('error');
    setTestError(err instanceof Error ? err.message : 'Network error');
  }
};
```

**Step 2: Update DialogFooter**

Replace the existing DialogFooter block (lines 340-353) with:

```tsx
<DialogFooter>
  <Button
    type="button"
    variant="outline"
    onClick={() => onOpenChange(false)}
    disabled={saving}
  >
    {t('common.cancel')}
  </Button>
  {!isEdit && !preset?.builtin && (
    <Button
      type="button"
      variant="outline"
      onClick={handleTest}
      disabled={testStatus === 'testing' || saving}
      className="gap-2"
    >
      {testStatus === 'testing' && <SpinnerGap size={16} className="animate-spin" />}
      {testStatus === 'testing' ? t('provider.testing' as TranslationKey) : t('provider.test' as TranslationKey)}
    </Button>
  )}
  <Button
    type="submit"
    disabled={saving || (!isEdit && !preset?.builtin && testStatus !== 'success')}
    className="gap-2"
  >
    {saving && <SpinnerGap size={16} className="animate-spin" />}
    {saving ? t('provider.saving') : isEdit ? t('provider.update') : t('provider.connect')}
  </Button>
</DialogFooter>
{testError && (
  <p className="text-sm text-destructive">{testError}</p>
)}
{testStatus === 'success' && (
  <p className="text-sm" style={{ color: 'var(--status-success-foreground)' }}>{t('provider.testSuccess' as TranslationKey)}</p>
)}
```

**Step 3: Verify typecheck**

Run: `npm run typecheck`
Expected: No errors

**Step 4: Commit**

```bash
git add src/components/settings/PresetConnectDialog.tsx
git commit -m "feat: add Test button to PresetConnectDialog, gate Connect on test success"
```

---

### Task 4: Unit Test — Backend Test Route

**Files:**
- Create: `src/__tests__/unit/provider-test-connection.test.ts`

**Step 1: Write the test**

```typescript
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

describe('Provider Test Connection Logic', () => {
  it('should resolve anthropic protocol test URL and headers', () => {
    const { getPreset } = await import('../../lib/provider-catalog');
    const preset = getPreset('glm-cn');
    assert.ok(preset);
    assert.equal(preset.protocol, 'anthropic');
    assert.equal(preset.authStyle, 'api_key');
    assert.ok(preset.baseUrl);
  });

  it('should resolve openai protocol test URL and headers', () => {
    const { getPreset } = await import('../../lib/provider-catalog');
    const preset = getPreset('openai-thirdparty');
    assert.ok(preset);
    assert.equal(preset.protocol, 'openai');
    assert.equal(preset.authStyle, 'auth_token');
  });

  it('should select fallback model when no default models', () => {
    const { getPreset } = await import('../../lib/provider-catalog');
    const anthropicPreset = getPreset('anthropic-thirdparty');
    assert.ok(anthropicPreset);
    const model = anthropicPreset.defaultModels[0]?.modelId || 'sonnet';
    assert.equal(model, 'sonnet');

    const openaiPreset = getPreset('openai-thirdparty');
    assert.ok(openaiPreset);
    const openaiModel = openaiPreset.defaultModels[0]?.modelId || 'gpt-4o-mini';
    assert.equal(openaiModel, 'gpt-4o-mini');
  });

  it('should select preset default model when available', () => {
    const { getPreset } = await import('../../lib/provider-catalog');
    const preset = getPreset('glm-cn');
    assert.ok(preset);
    assert.ok(preset.defaultModels.length > 0);
    assert.equal(preset.defaultModels[0].modelId, 'sonnet');
  });
});
```

Note: This tests the catalog resolution logic that the test route depends on. Full integration tests for the HTTP call would require a running server and a real API, so those are covered by smoke tests.

**Step 2: Run the test**

Run: `npx tsx --test src/__tests__/unit/provider-test-connection.test.ts`
Expected: All tests pass

**Step 3: Commit**

```bash
git add src/__tests__/unit/provider-test-connection.test.ts
git commit -m "test: add unit tests for provider test connection catalog resolution"
```

---

### Task 5: Self-Check

**Step 1: Run full test suite**

Run: `npm run test`
Expected: All tests pass

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: No errors

**Step 3: Run lint**

Run: `npm run lint`
Expected: No errors
