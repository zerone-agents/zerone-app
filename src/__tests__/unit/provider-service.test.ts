import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { ApiProvider } from '../../types';
import {
  getAllProviders,
  getProvider as dbGetProvider,
  createProvider,
  updateProvider as dbUpdateProvider,
  deleteProvider as dbDeleteProviderInternal,
  setSetting,
  getSetting,
  setDefaultProviderId,
  getDefaultProviderId,
} from '../../lib/db';
import {
  getProviders,
  getProvider,
  maskProviderForClient,
  deleteProvider,
  getAllModelGroups,
  setDefaultProvider,
  setDefaultModel,
  getDefaultModel,
  getOptions,
  setOptions,
  createFromPreset,
} from '../../lib/provider-service';

describe('ProviderService', () => {
  let testProviderIds: string[] = [];

  const createTestProvider = (overrides: { name?: string; protocol?: string; base_url?: string; api_key?: string; is_builtin?: number; options_json?: string; sort_order?: number } = {}): ApiProvider => {
    const provider = createProvider({
      name: overrides.name ?? `Test Provider ${Date.now()}`,
      protocol: (overrides.protocol ?? 'anthropic') as import('../../types').ApiProvider['protocol'],
      base_url: overrides.base_url ?? 'https://api.test.example.com',
      api_key: overrides.api_key ?? 'sk-test-key-12345678901234567890',
      is_builtin: overrides.is_builtin,
      options_json: overrides.options_json,
      sort_order: overrides.sort_order,
    });
    testProviderIds.push(provider.id);
    return provider;
  };

  beforeEach(() => {
    testProviderIds = [];
  });

afterEach(() => {
    for (const id of testProviderIds) {
      try {
        dbDeleteProviderInternal(id);
      } catch { /* ignore */ }
    }
    testProviderIds = [];
  });

  describe('getProviders', () => {
    it('returns providers ordered by sort_order', () => {
      const p1 = createTestProvider({ name: 'Provider A', sort_order: 0 });
      const p2 = createTestProvider({ name: 'Provider B', sort_order: 2 });
      const p3 = createTestProvider({ name: 'Provider C', sort_order: 1 });

      const providers = getProviders();
      assert.ok(providers.length >= 3, 'should have at least 3 providers');

      const testProviders = providers.filter(p => testProviderIds.includes(p.id));
      assert.equal(testProviders.length, 3, 'should have all test providers');

      const sortedByOrder = [...testProviders].sort((a, b) => a.sort_order - b.sort_order);
      assert.deepEqual(
        testProviders.map(p => p.sort_order),
        sortedByOrder.map(p => p.sort_order),
        'providers should be ordered by sort_order',
      );
    });
  });

  describe('getProvider', () => {
    it('returns provider by id', () => {
      const provider = createTestProvider({ name: 'Test Get' });
      const found = getProvider(provider.id);
      assert.ok(found);
      assert.equal(found.id, provider.id);
      assert.equal(found.name, 'Test Get');
    });

    it('returns undefined for non-existent id', () => {
      const found = getProvider('non-existent-id');
      assert.equal(found, undefined);
    });
  });

  describe('maskProviderForClient', () => {
    it('masks long API keys', () => {
      const provider = createTestProvider({ api_key: 'sk-very-long-key-12345678901234567890' });
      const masked = maskProviderForClient(provider);
      assert.ok(masked.api_key);
      assert.match(masked.api_key, /^sk-very-•+/);
      assert.notEqual(masked.api_key, provider.api_key);
    });

    it('handles short API keys', () => {
      const provider = createTestProvider({ api_key: 'short' });
      const masked = maskProviderForClient(provider);
      assert.equal(masked.api_key, '••••••••');
    });

    it('handles null API key', () => {
      const provider = createTestProvider({ api_key: '' });
      const masked = maskProviderForClient({ ...provider, api_key: null });
      assert.equal(masked.api_key, null);
    });
  });

  describe('deleteProvider', () => {
    it('deletes provider and returns true', () => {
      const provider = createTestProvider();
      const result = deleteProvider(provider.id);
      assert.equal(result, true);
      assert.equal(getProvider(provider.id), undefined);
    });

    it('returns false for non-existent provider', () => {
      const result = deleteProvider('non-existent-id');
      assert.equal(result, false);
    });

    it('auto-heals default when deleted', () => {
      const p1 = createTestProvider({ name: 'First' });
      const p2 = createTestProvider({ name: 'Second' });

      setDefaultProviderId(p1.id);
      assert.equal(getDefaultProviderId(), p1.id);

      deleteProvider(p1.id);
      testProviderIds = testProviderIds.filter(id => id !== p1.id);

      // Should pick the first remaining provider (p2)
      const newDefaultId = getDefaultProviderId();
      assert.ok(newDefaultId, 'should have a new default provider');
      assert.notEqual(newDefaultId, p1.id, 'should not be the deleted provider');
    });

    it('clears global model references', () => {
      const provider = createTestProvider();

      setSetting('global_default_model', 'test-model');
      setSetting('global_default_model_provider', provider.id);

      deleteProvider(provider.id);
      testProviderIds = testProviderIds.filter(id => id !== provider.id);

      assert.equal(getSetting('global_default_model'), '');
      assert.equal(getSetting('global_default_model_provider'), '');
    });

    it('sets builtin_provider_dismissed when deleting builtin', () => {
      const provider = createTestProvider({ is_builtin: 1 });

      deleteProvider(provider.id);
      testProviderIds = testProviderIds.filter(id => id !== provider.id);

      assert.equal(getSetting('builtin_provider_dismissed'), '1');
    });
  });

  describe('getAllModelGroups', () => {
    it('returns groups with models', () => {
      const provider = createTestProvider({ name: 'Model Test Provider' });
      const groups = getAllModelGroups();

      assert.ok(groups.length >= 1);
      const testGroup = groups.find(g => g.provider_id === provider.id);
      assert.ok(testGroup);
      assert.ok(testGroup.models.length >= 0);
    });

    it('excludes gemini-image protocol', () => {
      const provider = createTestProvider({
        name: 'Gemini Image Provider',
        protocol: 'gemini-image',
        base_url: 'https://generativelanguage.googleapis.com/v1beta',
      });

      const groups = getAllModelGroups();
      const geminiGroup = groups.find(g => g.provider_id === provider.id);
      assert.equal(geminiGroup, undefined);
    });

    it('auto-heals stale default provider', () => {
      setSetting('default_provider_id', 'deleted-provider-id');
      setSetting('global_default_model_provider', 'deleted-provider-id');

      const provider = createTestProvider();

      const groups = getAllModelGroups();

      const newDefault = getDefaultProviderId();
      assert.ok(newDefault);
      assert.notEqual(newDefault, 'deleted-provider-id');
    });
  });

  describe('settings', () => {
    it('setDefaultProvider updates settings', () => {
      const provider = createTestProvider();
      setDefaultProvider(provider.id);
      assert.equal(getDefaultProviderId(), provider.id);
    });

    it('setDefaultModel updates settings', () => {
      const provider = createTestProvider();
      setDefaultModel('test-model-id', provider.id);
      assert.equal(getSetting('global_default_model'), 'test-model-id');
      assert.equal(getSetting('global_default_model_provider'), provider.id);
    });

    it('getDefaultModel returns model and provider', () => {
      const provider = createTestProvider();
      setSetting('global_default_model', 'my-model');
      setSetting('global_default_model_provider', provider.id);

      const result = getDefaultModel();
      assert.deepEqual(result, { model: 'my-model', provider_id: provider.id });
    });

    it('getDefaultModel returns null when not set', () => {
      setSetting('global_default_model', '');
      setSetting('global_default_model_provider', '');

      const result = getDefaultModel();
      assert.equal(result, null);
    });

    it('getOptions returns global options', () => {
      const provider = createTestProvider();
      setSetting('global_default_model', 'global-model');
      setSetting('global_default_model_provider', provider.id);

      const options = getOptions(null);
      assert.equal(options.default_model, 'global-model');
      assert.equal(options.default_model_provider, provider.id);
    });

    it('setOptions updates global options', () => {
      setOptions(null, { default_model: 'new-global-model' });
      assert.equal(getSetting('global_default_model'), 'new-global-model');
    });

    it('getOptions returns provider options', () => {
      const provider = createTestProvider({ options_json: '{"thinking_mode":"adaptive"}' });
      const options = getOptions(provider.id);
      assert.equal(options.thinking_mode, 'adaptive');
    });

    it('setOptions updates provider options', () => {
      const provider = createTestProvider();
      setOptions(provider.id, { thinking_mode: 'enabled' });
      const options = getOptions(provider.id);
      assert.equal(options.thinking_mode, 'enabled');
    });
  });

  describe('createFromPreset', () => {
    it('creates provider from preset', () => {
      const provider = createFromPreset('anthropic-official', { api_key: 'new-api-key' });
      testProviderIds.push(provider.id);

      assert.ok(provider.id);
      assert.equal(provider.name, 'Anthropic');
      assert.equal(provider.protocol, 'anthropic');
      assert.equal(provider.api_key, 'new-api-key');
    });

    it('throws for unknown preset', () => {
      assert.throws(
        () => createFromPreset('unknown-preset', {}),
        /Unknown preset/,
      );
    });
  });
});