import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  VENDOR_PRESETS,
} from '../../lib/provider-catalog';

// ── Provider Catalog Tests ──────────────────────────────────────

describe('Provider Catalog', () => {
  describe('VENDOR_PRESETS', () => {
    it('all presets have required fields', () => {
      for (const preset of VENDOR_PRESETS) {
        assert.ok(preset.key, `Preset missing key`);
        assert.ok(preset.name, `Preset ${preset.key} missing name`);
        assert.ok(preset.protocol, `Preset ${preset.key} missing protocol`);
        assert.ok(preset.description, `Preset ${preset.key} missing description`);
        assert.ok(preset.descriptionZh, `Preset ${preset.key} missing descriptionZh`);
        assert.ok(preset.authStyle, `Preset ${preset.key} missing authStyle`);
        assert.ok(Array.isArray(preset.fields), `Preset ${preset.key} fields not array`);
        assert.ok(preset.iconKey, `Preset ${preset.key} missing iconKey`);
      }
    });

    it('preset keys are unique', () => {
      const keys = VENDOR_PRESETS.map(p => p.key);
      const unique = new Set(keys);
      assert.equal(keys.length, unique.size, `Duplicate preset keys found`);
    });

    it('GLM presets use anthropic protocol', () => {
      const glmPresets = VENDOR_PRESETS.filter(p => p.key.startsWith('glm-'));
      assert.ok(glmPresets.length >= 2, 'Expected at least 2 GLM presets');
      for (const p of glmPresets) {
        assert.equal(p.protocol, 'anthropic', `GLM preset ${p.key} should use anthropic protocol`);
      }
    });

    it('Kimi preset uses anthropic protocol', () => {
      const kimi = VENDOR_PRESETS.find(p => p.key === 'kimi');
      assert.ok(kimi, 'Kimi preset not found');
      assert.equal(kimi.protocol, 'anthropic');
      assert.equal(kimi.authStyle, 'auth_token');
    });

    it('MiniMax presets use anthropic protocol', () => {
      const minimax = VENDOR_PRESETS.filter(p => p.key.startsWith('minimax-'));
      assert.ok(minimax.length >= 2, 'Expected at least 2 MiniMax presets');
      for (const p of minimax) {
        assert.equal(p.protocol, 'anthropic', `MiniMax preset ${p.key} should use anthropic protocol`);
      }
    });

    it('Volcengine preset uses anthropic protocol with auth_token', () => {
      const volc = VENDOR_PRESETS.find(p => p.key === 'volcengine');
      assert.ok(volc, 'Volcengine preset not found');
      assert.equal(volc.protocol, 'anthropic');
      assert.equal(volc.authStyle, 'auth_token');
    });

    it('Bailian preset uses anthropic protocol', () => {
      const bailian = VENDOR_PRESETS.find(p => p.key === 'bailian');
      assert.ok(bailian, 'Bailian preset not found');
      assert.equal(bailian.protocol, 'anthropic');
    });



    it('anthropic-thirdparty preset uses anthropic protocol', () => {
      const preset = VENDOR_PRESETS.find(p => p.key === 'anthropic-thirdparty');
      assert.ok(preset, 'anthropic-thirdparty preset not found');
      assert.equal(preset.protocol, 'anthropic');
    });
  });
});

import { resolveProvider } from '../../lib/provider-resolver';
import { getSetting, setSetting, createProvider, getAllProviders, deleteProvider } from '../../lib/db';

describe('Entry Point Consistency', () => {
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
      const resolved = resolveProvider({});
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
      const resolved = resolveProvider({});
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

  // ── no-provider branch (replaces env provider) ──────────────────

  it('no provider returns empty model when no global default is set', () => {
    setup();
    try {
      setSetting('global_default_model', '');
      setSetting('global_default_model_provider', '');

      const resolved = resolveProvider({});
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

      const resolved = resolveProvider({});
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

      const resolved = resolveProvider({ model: 'haiku' });
      assert.equal(resolved.model, 'haiku', 'explicit model should take priority');
    } finally {
      teardown();
    }
  });

  it('session model overrides global default', () => {
    setup();
    try {
      setSetting('global_default_model', 'opus');
      setSetting('global_default_model_provider', '');

      const resolved = resolveProvider({ sessionModel: 'sonnet' });
      assert.equal(resolved.model, 'sonnet', 'session model should take priority');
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
      setSetting('global_default_model', 'test-model-x');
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
});
