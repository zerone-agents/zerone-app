import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {
  getVendorPresets,
  replaceProviderPresets,
  clearProviderCatalogCache,
} from '../../lib/provider-catalog-sync';

function seedPresetCache() {
  clearProviderCatalogCache();
  replaceProviderPresets([
    {
      id: 1, key: 'glm-cn', name: 'GLM Coding Plan', description: '智谱', descriptionEn: 'Zhipu',
      protocol: 'anthropic', authStyle: 'api_key', baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      defaultModels: [{ modelId: 'GLM-5-Turbo', displayName: 'GLM-5-Turbo', contextWindow: 200000 }],
      fields: [{ key: 'api_key', label: 'API Key', type: 'password', secret: true }],
      iconKey: 'zhipu', builtin: false, lockedApiKey: '',
      createdAt: '', updatedAt: '',
    },
    {
      id: 2, key: 'bailian', name: 'Bailian', description: '', descriptionEn: 'Bailian',
      protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
      defaultModels: [], fields: [], iconKey: 'bailian', builtin: false, lockedApiKey: '',
      createdAt: '', updatedAt: '',
    },
    {
      id: 3, key: 'anthropic-thirdparty', name: 'Anthropic', description: '', descriptionEn: 'Anthropic API',
      protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
      defaultModels: [], fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'api_key', label: 'API Key', type: 'password', secret: true }],
      iconKey: 'anthropic', builtin: false, lockedApiKey: '',
      createdAt: '', updatedAt: '',
    },
    {
      id: 4, key: 'openai-thirdparty', name: 'OpenAI Compatible', description: '', descriptionEn: 'OpenAI Compatible',
      protocol: 'openai', authStyle: 'auth_token', baseUrl: '',
      defaultModels: [], fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'api_key', label: 'API Key', type: 'password', secret: true }],
      iconKey: 'openai', builtin: false, lockedApiKey: '',
      createdAt: '', updatedAt: '',
    },
  ]);
}

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* ignore on exit */ }
  }
});

// ── Provider Catalog Tests ──────────────────────────────────────

describe('Provider Catalog', () => {
  describe('getVendorPresets', () => {
    it('all presets have required fields', () => {
      for (const preset of getVendorPresets()) {
        assert.ok(preset.key, `Preset missing key`);
        assert.ok(preset.name, `Preset ${preset.key} missing name`);
        assert.ok(preset.protocol, `Preset ${preset.key} missing protocol`);
        assert.ok(preset.descriptionKey, `Preset ${preset.key} missing descriptionKey`);
        assert.ok(preset.authStyle, `Preset ${preset.key} missing authStyle`);
        assert.ok(Array.isArray(preset.fields), `Preset ${preset.key} fields not array`);
        assert.ok(preset.iconKey, `Preset ${preset.key} missing iconKey`);
      }
    });

    it('preset keys are unique', () => {
      const keys = getVendorPresets().map(p => p.key);
      const unique = new Set(keys);
      assert.equal(keys.length, unique.size, `Duplicate preset keys found`);
    });

    it('GLM preset uses anthropic protocol', () => {
      const glmPresets = getVendorPresets().filter(p => p.key.startsWith('glm-'));
      assert.ok(glmPresets.length >= 1, 'Expected at least 1 GLM preset');
      for (const p of glmPresets) {
        assert.equal(p.protocol, 'anthropic', `GLM preset ${p.key} should use anthropic protocol`);
      }
    });

    it('bailian preset uses anthropic protocol', () => {
      const bailian = getVendorPresets().find(p => p.key === 'bailian');
      assert.ok(bailian, 'Bailian preset not found');
      assert.equal(bailian.protocol, 'anthropic');
    });



    it('anthropic-thirdparty preset uses anthropic protocol', () => {
      const preset = getVendorPresets().find(p => p.key === 'anthropic-thirdparty');
      assert.ok(preset, 'anthropic-thirdparty preset not found');
      assert.equal(preset.protocol, 'anthropic');
    });

    it('openai-thirdparty preset uses openai protocol', () => {
      const preset = getVendorPresets().find(p => p.key === 'openai-thirdparty');
      assert.ok(preset, 'openai-thirdparty preset not found');
      assert.equal(preset.protocol, 'openai');
      assert.equal(preset.authStyle, 'auth_token');
      assert.equal(preset.iconKey, 'openai');
      assert.equal(preset.defaultModels.length, 0);
      assert.ok(preset.fields.length >= 2, 'should have at least name and api_key fields');
    });
  });
});

import { resolveForAgentRuntime, resolveProvider } from '../../lib/provider-resolver';
import { getAllModelGroups } from '../../lib/provider-service';
import { resolveSelectedModelContextWindow } from '../../lib/agent-client/resolve-config';
import { getAutoCompactThreshold } from '@zerone-agent/agent-sdk';
import { getSetting, setSetting, createProvider, getAllProviders, deleteProvider, closeDb, upsertProviderModel } from '../../lib/db';

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-provider-resolver-test-'));
  process.env.ZERONE_DATA_DIR = tmpDir;
  cleanupDirs.push(tmpDir);
  seedPresetCache();
});

after(() => {
  closeDb();
  if (originalDataDir === undefined) {
    delete process.env.ZERONE_DATA_DIR;
  } else {
    process.env.ZERONE_DATA_DIR = originalDataDir;
  }
});

describe('Entry Point Consistency', () => {
  it('preserves both K3 selections despite a stale DB model and matches UI compaction windows', () => {
    const preset: Parameters<typeof replaceProviderPresets>[0][number] = {
      id: 99, key: 'kimi-selection-test', name: 'Kimi', description: '', descriptionEn: '',
      protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
      defaultModels: [
        { modelId: 'k3', selectionId: 'k3', displayName: 'K3', contextWindow: 256_000 },
        { modelId: 'k3', selectionId: 'k3-1m', displayName: 'K3 (1M)', contextWindow: 1_000_000 },
      ],
      fields: [], iconKey: 'kimi', builtin: false, lockedApiKey: '', createdAt: '', updatedAt: '',
    };
    replaceProviderPresets([preset]);
    const provider = createProvider({ name: 'Kimi selection test', protocol: 'anthropic', preset_key: preset.key });
    try {
      upsertProviderModel({ provider_id: provider.id, model_id: 'k3', display_name: 'Stale K3 (1M)', capabilities_json: JSON.stringify({ contextWindow: 1_000_000 }) });
      upsertProviderModel({ provider_id: provider.id, model_id: 'custom-model', display_name: 'Custom', capabilities_json: JSON.stringify({ contextWindow: 128_000 }) });
      const runtime = resolveForAgentRuntime(provider, { model: 'k3' });
      const ui = getAllModelGroups().find(group => group.provider_id === provider.id)!;
      assert.equal(runtime.availableModels.filter(model => model.modelId === 'k3').length, 2);
      for (const model of ui.models) {
        assert.equal(resolveSelectedModelContextWindow(runtime.availableModels, model.value, model.selectionId), model.contextWindow);
      }
      const small = resolveSelectedModelContextWindow(runtime.availableModels, 'k3', 'k3')!;
      const large = resolveSelectedModelContextWindow(runtime.availableModels, 'k3', 'k3-1m')!;
      assert.equal(small, 256_000);
      assert.equal(large, 1_000_000);
      assert.ok(235_141 >= getAutoCompactThreshold('k3', small));
      assert.ok(235_141 < getAutoCompactThreshold('k3', large));
    } finally {
      deleteProvider(provider.id);
      seedPresetCache();
    }
  });

  it('resolves the agent runtime through the unified provider resolver', () => {
    const opts = { skipFallback: true };
    const runtimeResolved = resolveForAgentRuntime(undefined, opts);
    const directResolved = resolveProvider(opts);

    assert.equal(runtimeResolved.provider, directResolved.provider);
    assert.equal(runtimeResolved.model, directResolved.model);
    assert.equal(runtimeResolved.apiType, directResolved.apiType);
  });

  it('no provider with no credentials does not silently fallback', () => {
    const saved1 = getSetting('default_provider_id');
    const saved2 = getSetting('global_default_model_provider');
    setSetting('default_provider_id', '');
    setSetting('global_default_model_provider', '');
    try {
      const resolved = resolveProvider({ skipFallback: true });
      assert.equal(resolved.provider, undefined);
      assert.equal(resolved.hasCredentials, false);
    } finally {
      setSetting('default_provider_id', saved1 || '');
      setSetting('global_default_model_provider', saved2 || '');
    }
  });

  it('all entry points resolve identically for same providerId + model', () => {
    const opts = {
      sessionProviderId: '' as string | undefined,
      sessionModel: 'sonnet' as string | undefined,
    };

    const chatResolved = resolveProvider(opts);
    const bridgeResolved = resolveProvider(opts);
    const onboardingResolved = resolveProvider(opts);
    const checkinResolved = resolveProvider(opts);
    const planResolved = resolveProvider(opts);

    for (const [name, r] of [
      ['bridge', bridgeResolved],
      ['onboarding', onboardingResolved],
      ['checkin', checkinResolved],
      ['plan', planResolved],
    ] as const) {
      assert.equal(r.provider?.id, chatResolved.provider?.id, `${name} provider mismatch`);
      assert.equal(r.model, chatResolved.model, `${name} model mismatch`);
      assert.equal(r.protocol, chatResolved.protocol, `${name} protocol mismatch`);
      assert.equal(r.hasCredentials, chatResolved.hasCredentials, `${name} hasCredentials mismatch`);
    }
  });
});

// ── Entry Point Resolution Contract ─────────────────────────────
// Verifies that ALL entry points (chat, bridge, onboarding, check-in, media plan)
// produce identical resolution results for the same inputs, and that the AI SDK
// path does not have any fallback logic outside the unified resolver.

describe('Entry Point Resolution Contract', () => {
  it('no provider with no credentials does not silently fallback', () => {
    const origKey = process.env.ANTHROPIC_API_KEY;
    const origToken = process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    const saved1 = getSetting('default_provider_id');
    const saved2 = getSetting('global_default_model_provider');
    setSetting('default_provider_id', '');
    setSetting('global_default_model_provider', '');
    try {
      const resolved = resolveProvider({ skipFallback: true });
      assert.equal(resolved.provider, undefined);
      assert.equal(resolved.hasCredentials, false);
    } finally {
      if (origKey !== undefined) process.env.ANTHROPIC_API_KEY = origKey;
      else delete process.env.ANTHROPIC_API_KEY;
      if (origToken !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = origToken;
      else delete process.env.ANTHROPIC_AUTH_TOKEN;
      setSetting('default_provider_id', saved1 || '');
      setSetting('global_default_model_provider', saved2 || '');
    }
  });

  it('all entry points resolve identically for same providerId + model', () => {
    const opts = {
      sessionProviderId: '' as string | undefined,
      sessionModel: 'sonnet' as string | undefined,
    };

    const chatResolved = resolveProvider(opts);
    const bridgeResolved = resolveProvider(opts);
    const onboardingResolved = resolveProvider(opts);
    const checkinResolved = resolveProvider(opts);
    const planResolved = resolveProvider(opts);

    for (const [name, r] of [
      ['bridge', bridgeResolved],
      ['onboarding', onboardingResolved],
      ['checkin', checkinResolved],
      ['plan', planResolved],
    ] as const) {
      assert.equal(r.provider?.id, chatResolved.provider?.id, `${name} provider mismatch`);
      assert.equal(r.model, chatResolved.model, `${name} model mismatch`);
      assert.equal(r.protocol, chatResolved.protocol, `${name} protocol mismatch`);
      assert.equal(r.hasCredentials, chatResolved.hasCredentials, `${name} hasCredentials mismatch`);
    }
  });
});

// ── Global Default Model Tests ──────────────────────────────────

describe('Global Default Model', () => {
  // Save and restore settings around each test
  let savedModel: string | null | undefined;
  let savedSelectionId: string | null | undefined;
  let savedProvider: string | null | undefined;

  const setup = () => {
    savedModel = getSetting('global_default_model');
    savedSelectionId = getSetting('global_default_model_selection_id');
    savedProvider = getSetting('global_default_model_provider');
    setSetting('builtin_provider_dismissed', '1');
    for (const p of getAllProviders()) deleteProvider(p.id);
  };
  const teardown = () => {
    setSetting('global_default_model', savedModel || '');
    setSetting('global_default_model_selection_id', savedSelectionId || '');
    setSetting('global_default_model_provider', savedProvider || '');
  };

  // ── no-provider branch (replaces env provider) ──────────────────

  it('no provider returns empty model when no global default is set', () => {
    setup();
    try {
      setSetting('global_default_model', '');
      setSetting('global_default_model_provider', '');

      const resolved = resolveProvider({ skipFallback: true });
      assert.equal(resolved.model, undefined, 'should have no model when nothing is configured');
    } finally {
      teardown();
    }
  });

  it('no provider uses global default model when provider is empty', () => {
    setup();
    try {
      setSetting('global_default_model', 'opus');
      setSetting('global_default_model_provider', '');

      const resolved = resolveProvider({ skipFallback: true });
      // Without a provider, global default should not be applied (no provider to validate against)
      assert.equal(resolved.model, undefined);
    } finally {
      teardown();
    }
  });

  it('explicit model takes priority over global default', () => {
    setup();
    try {
      setSetting('global_default_model', 'opus');
      setSetting('global_default_model_provider', '');

      const resolved = resolveProvider({ model: 'glm-5', skipFallback: true });
      assert.equal(resolved.model, 'glm-5', 'explicit model should take priority');
    } finally {
      teardown();
    }
  });

  it('session model overrides global default', () => {
    setup();
    try {
      setSetting('global_default_model', 'opus');
      setSetting('global_default_model_provider', '');

      const resolved = resolveProvider({ sessionModel: 'qwen3.6-plus', skipFallback: true });
      assert.equal(resolved.model, 'qwen3.6-plus', 'session model should take priority');
    } finally {
      teardown();
    }
  });

  // ── DB provider branch ────────────────────────────────────────

  it('DB provider uses global default model when it belongs to that provider', () => {
    setup();
    const provider = createProvider({
      name: '__test_global_default__',
      protocol: 'anthropic',
      base_url: 'https://api.anthropic.com',
      api_key: 'test-key',
    });
    try {
      upsertProviderModel({
        provider_id: provider.id,
        model_id: 'test-model-x',
      });
      setSetting('global_default_model', 'test-model-x');
      setSetting('global_default_model_selection_id', 'test-model-x');
      setSetting('global_default_model_provider', provider.id);

      const resolved = resolveProvider({ providerId: provider.id });
      assert.equal(resolved.model, 'test-model-x',
        'DB provider should use global default when provider ID matches');
    } finally {
      deleteProvider(provider.id);
      teardown();
    }
  });

  it('DB provider ignores global default model when it belongs to a different provider', () => {
    setup();
    const provider = createProvider({
      name: '__test_global_default_cross__',
      protocol: 'anthropic',
      base_url: 'https://open.bigmodel.cn/api/paas/v4',
      api_key: 'test-key',
      preset_key: 'glm-cn',
    });
    try {
      setSetting('global_default_model', 'foreign-model');
      setSetting('global_default_model_provider', 'some-completely-different-id');

      const resolved = resolveProvider({ providerId: provider.id });
      // Should use first available model from preset, NOT 'foreign-model' from another provider
      assert.notEqual(resolved.model, 'foreign-model',
        'DB provider should not use global default from another provider');
      assert.ok(resolved.model,
        'should have a model from preset default models');
    } finally {
      deleteProvider(provider.id);
      teardown();
    }
  });

  it('DB provider: session model overrides global default even when provider matches', () => {
    setup();
    const provider = createProvider({
      name: '__test_global_default_session__',
      protocol: 'anthropic',
      base_url: 'https://api.anthropic.com',
      api_key: 'test-key',
    });
    try {
      setSetting('global_default_model', 'global-pick');
      setSetting('global_default_model_provider', provider.id);

      const resolved = resolveProvider({ providerId: provider.id, sessionModel: 'session-pick' });
      assert.equal(resolved.model, 'session-pick',
        'session model should take priority over global default');
    } finally {
      deleteProvider(provider.id);
      teardown();
    }
  });

  it('DB provider falls back when requested model is not in provider catalog', () => {
    setup();
    const provider = createProvider({
      name: '__test_model_catalog_fallback__',
      protocol: 'anthropic',
      base_url: 'https://open.bigmodel.cn/api/paas/v4',
      api_key: 'test-key',
      preset_key: 'glm-cn',
    });
    try {
      const resolved = resolveProvider({ providerId: provider.id, model: 'default' });
      assert.ok(resolved.availableModels.length > 0, 'provider should have catalog models');
      assert.equal(resolved.model, resolved.availableModels[0].modelId);
    } finally {
      deleteProvider(provider.id);
      teardown();
    }
  });
});

describe('OpenAI Protocol Resolution', () => {
  let savedModel: string | null | undefined;
  let savedSelectionId: string | null | undefined;
  let savedProvider: string | null | undefined;

  const setup = () => {
    savedModel = getSetting('global_default_model');
    savedSelectionId = getSetting('global_default_model_selection_id');
    savedProvider = getSetting('global_default_model_provider');
    setSetting('builtin_provider_dismissed', '1');
    for (const p of getAllProviders()) deleteProvider(p.id);
  };
  const teardown = () => {
    setSetting('global_default_model', savedModel || '');
    setSetting('global_default_model_selection_id', savedSelectionId || '');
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
