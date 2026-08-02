import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';
import type { ApiProvider } from '../../types';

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

// Set a temp data dir before importing db module
tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-provider-test-'));
process.env.ZERONE_DATA_DIR = tmpDir;
cleanupDirs.push(tmpDir);

import {
  getProvider as dbGetProvider,
  createProvider,
  deleteProvider as dbDeleteProviderInternal,
  setSetting,
  getSetting,
  setDefaultProviderId,
  getDefaultProviderId,
  closeDb,
  upsertProviderModel,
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
import { replaceProviderPresets, clearProviderCatalogCache } from '../../lib/provider-catalog-sync';

function seedGlmPreset() {
  clearProviderCatalogCache();
  replaceProviderPresets([{
    id: 1, key: 'glm-cn', name: 'GLM Coding Plan', description: '', descriptionEn: '',
    protocol: 'anthropic', authStyle: 'api_key', baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    defaultModels: [{ modelId: 'GLM-5-Turbo', displayName: 'GLM-5-Turbo', contextWindow: 200000 }],
    fields: [{ key: 'api_key', label: 'API Key', type: 'password', secret: true }],
    iconKey: 'zhipu', builtin: false, lockedApiKey: '',
    createdAt: '', updatedAt: '',
  }]);
}

function seedBuiltinPreset() {
  clearProviderCatalogCache();
  replaceProviderPresets([{
    id: 1, key: 'zerone-working-plan', name: 'Zerone Working Plan', description: '', descriptionEn: '',
    protocol: 'anthropic', authStyle: 'api_key', baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    defaultModels: [{ modelId: 'zerone-model', displayName: 'Zerone Model', contextWindow: 200000 }],
    fields: [], iconKey: 'anthropic', builtin: true, lockedApiKey: 'builtin-key',
    createdAt: '', updatedAt: '',
  }]);
}

describe('ProviderService', () => {
  let testProviderIds: string[] = [];

  const createTestProvider = (overrides: { name?: string; protocol?: string; base_url?: string; api_key?: string; is_builtin?: number; options_json?: string; sort_order?: number; preset_key?: string } = {}): ApiProvider => {
    const provider = createProvider({
      name: overrides.name ?? `Test Provider ${Date.now()}`,
      protocol: (overrides.protocol ?? 'anthropic') as import('../../types').ApiProvider['protocol'],
      base_url: overrides.base_url ?? 'https://api.test.example.com',
      api_key: overrides.api_key ?? 'sk-test-key-12345678901234567890',
      is_builtin: overrides.is_builtin,
      options_json: overrides.options_json,
      sort_order: overrides.sort_order,
      preset_key: overrides.preset_key,
    });
    testProviderIds.push(provider.id);
    return provider;
  };

  beforeEach(() => {
    testProviderIds = [];
    closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-provider-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    cleanupDirs.push(tmpDir);
    seedGlmPreset();
  });

  afterEach(() => {
    for (const id of testProviderIds) {
      try {
        dbDeleteProviderInternal(id);
      } catch { /* ignore */ }
    }
    testProviderIds = [];
    closeDb();
    (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = null;
    if (originalDataDir === undefined) {
      delete process.env.ZERONE_DATA_DIR;
    } else {
      process.env.ZERONE_DATA_DIR = originalDataDir;
    }
  });

  describe('getProviders', () => {
    it('initializes the builtin provider as default when providers are first read', () => {
      seedBuiltinPreset();

      const providers = getProviders();

      assert.equal(providers.length, 1);
      assert.equal(providers[0].is_builtin, 1);
      assert.equal(providers[0].preset_key, 'zerone-working-plan');
      assert.equal(getDefaultProviderId(), providers[0].id);
    });

    it('returns providers ordered by sort_order', () => {
      createTestProvider({ name: 'Provider A', sort_order: 0 });
      createTestProvider({ name: 'Provider B', sort_order: 2 });
      createTestProvider({ name: 'Provider C', sort_order: 1 });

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
      assert.ok(masked.api_key.includes('•'));
      assert.ok(masked.api_key.length < provider.api_key!.length);
    });

    it('handles short API keys', () => {
      const provider = createTestProvider({ api_key: 'sk-short' });
      const masked = maskProviderForClient(provider);
      assert.equal(masked.api_key, '••••••••');
    });

    it('handles null API key', () => {
      const provider = createTestProvider({ api_key: '' });
      const masked = maskProviderForClient(provider);
      assert.equal(masked.api_key, '');
    });
  });

  describe('deleteProvider', () => {
    it('deletes provider and returns true', () => {
      const provider = createTestProvider();
      const result = deleteProvider(provider.id);
      assert.strictEqual(result, true);
      assert.equal(dbGetProvider(provider.id), undefined);
    });

    it('returns false for non-existent provider', () => {
      const result = deleteProvider('non-existent');
      assert.strictEqual(result, false);
    });

    it('auto-heals default when deleted', () => {
      const p1 = createTestProvider({ name: 'P1' });
      createTestProvider({ name: 'P2' });
      setDefaultProviderId(p1.id);

      deleteProvider(p1.id);

      const newDefault = getDefaultProviderId();
      assert.ok(newDefault);
      assert.notEqual(newDefault, p1.id);
    });

    it('clears global model references', () => {
      const provider = createTestProvider();
      setSetting('global_default_model', 'test-model');
      setSetting('global_default_model_provider', provider.id);

      deleteProvider(provider.id);

      assert.equal(getSetting('global_default_model'), '');
      assert.equal(getSetting('global_default_model_provider'), '');
    });

    it('sets builtin_provider_dismissed when deleting builtin', () => {
      const provider = createTestProvider({ is_builtin: 1 });
      setSetting('builtin_provider_dismissed', '0');

      deleteProvider(provider.id);

      assert.equal(getSetting('builtin_provider_dismissed'), '1');
    });
  });

  describe('getAllModelGroups', () => {
    it('exposes the remote selection ID for a catalog model', () => {
      clearProviderCatalogCache();
      replaceProviderPresets([{
        id: 1, key: 'glm-cn', name: 'GLM Coding Plan', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: 'https://open.bigmodel.cn/api/anthropic',
        defaultModels: [{ modelId: 'kimi-k3', selectionId: 'kimi-k3-2', displayName: 'Kimi K3' }],
        fields: [{ key: 'api_key', label: 'API Key', type: 'password', secret: true }],
        iconKey: 'zhipu', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      }]);
      const provider = createTestProvider({ name: 'Kimi Catalog Test', preset_key: 'glm-cn' });

      const group = getAllModelGroups().find((entry) => entry.provider_id === provider.id);

      assert.equal(group?.models[0].selectionId, 'kimi-k3-2');
    });

    it('initializes builtin models when model groups are first read', () => {
      seedBuiltinPreset();

      const groups = getAllModelGroups();

      assert.equal(groups.length, 1);
      assert.equal(groups[0].models[0].value, 'zerone-model');
    });

    it('returns groups with models', () => {
      createTestProvider({ name: 'Group Test', preset_key: 'glm-cn' });
      const groups = getAllModelGroups();
      assert.ok(groups.length > 0);
      assert.ok(groups[0].models.length > 0);
    });

    it('uses the remote catalog metadata instead of stale seeded preset models', () => {
      const provider = createTestProvider({ name: 'Catalog Test', preset_key: 'glm-cn' });
      upsertProviderModel({
        provider_id: provider.id,
        model_id: 'GLM-5-Turbo',
        display_name: 'Old local display name',
      });

      const group = getAllModelGroups().find((entry) => entry.provider_id === provider.id);

      assert.deepEqual(group?.models, [{
        value: 'GLM-5-Turbo',
        selectionId: 'GLM-5-Turbo',
        label: 'GLM-5-Turbo',
        contextWindow: 200000,
      }]);
    });

    it('keeps catalog entries with the same model ID when selection IDs differ', () => {
      clearProviderCatalogCache();
      replaceProviderPresets([{
        id: 1, key: 'kimi-cn', name: 'Kimi', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: 'https://example.com',
        defaultModels: [
          { modelId: 'k3', selectionId: 'k3-stable', displayName: 'K3' },
          { modelId: 'k3', selectionId: 'k3-preview', displayName: 'K3 preview' },
        ],
        fields: [{ key: 'api_key', label: 'API Key', type: 'password', secret: true }],
        iconKey: 'kimi', builtin: false, lockedApiKey: '', createdAt: '', updatedAt: '',
      }]);
      const provider = createTestProvider({ name: 'Kimi Duplicate Test', preset_key: 'kimi-cn' });

      const group = getAllModelGroups().find((entry) => entry.provider_id === provider.id);

      assert.deepEqual(group?.models.map((model) => ({
        value: model.value,
        selectionId: model.selectionId,
      })), [
        { value: 'k3', selectionId: 'k3-stable' },
        { value: 'k3', selectionId: 'k3-preview' },
      ]);
    });

    it('auto-heals stale default provider', () => {
      setDefaultProviderId('stale-id');
      getAllModelGroups(); // should trigger cleanup
      const current = getDefaultProviderId();
      assert.notEqual(current, 'stale-id');
    });
  });

  describe('settings', () => {
    it('setDefaultProvider updates settings', () => {
      const provider = createTestProvider();
      setDefaultProvider(provider.id);
      assert.equal(getDefaultProviderId(), provider.id);
    });

    it('setDefaultModel updates settings', () => {
      setDefaultModel('m1', 'selection-1', 'p1');
      assert.equal(getSetting('global_default_model'), 'm1');
      assert.equal(getSetting('global_default_model_selection_id'), 'selection-1');
      assert.equal(getSetting('global_default_model_provider'), 'p1');
    });

    it('getDefaultModel returns model and provider', () => {
      setSetting('global_default_model', 'm1');
      setSetting('global_default_model_selection_id', 'selection-1');
      setSetting('global_default_model_provider', 'p1');
      const res = getDefaultModel();
      assert.deepEqual(res, { model: 'm1', selection_id: 'selection-1', provider_id: 'p1' });
    });

    it('getDefaultModel returns null when not set', () => {
      setSetting('global_default_model', '');
      setSetting('global_default_model_selection_id', '');
      setSetting('global_default_model_provider', '');
      assert.equal(getDefaultModel(), null);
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
      const provider = createTestProvider({ options_json: '{"default_model":"test-model"}' });
      const options = getOptions(provider.id);
      assert.equal(options.default_model, 'test-model');
    });

    it('setOptions updates provider options', () => {
      const provider = createTestProvider();
      setOptions(provider.id, { default_model: 'updated-model' });
      const options = getOptions(provider.id);
      assert.equal(options.default_model, 'updated-model');
    });
  });

  describe('createFromPreset', () => {
    it('creates provider from preset', () => {
      const provider = createFromPreset('glm-cn', { api_key: 'test-key' });
      testProviderIds.push(provider.id);

      assert.ok(provider.id);
      assert.equal(provider.name, 'GLM Coding Plan');
      assert.equal(provider.protocol, 'anthropic');
      assert.equal(provider.base_url, 'https://open.bigmodel.cn/api/anthropic');
      assert.equal(provider.api_key, 'test-key');
      assert.equal(provider.preset_key, 'glm-cn');
    });

    it('persists effort levels for custom models', () => {
      const provider = createFromPreset('glm-cn', {
        api_key: 'test-key',
        custom_models: [{
          modelId: 'custom-reasoning-model',
          displayName: 'Custom Reasoning Model',
          contextWindow: 128000,
          efforts: ['low', 'high', 'max'],
        }],
      });
      testProviderIds.push(provider.id);

      const model = getAllModelGroups()
        .find((group) => group.provider_id === provider.id)
        ?.models.find((entry) => entry.value === 'custom-reasoning-model');

      assert.equal(model?.contextWindow, 128000);
      assert.equal(model?.label, 'Custom Reasoning Model');
      assert.deepEqual(model?.efforts, ['low', 'high', 'max']);
    });

    it('throws for unknown preset', () => {
      assert.throws(
        () => createFromPreset('unknown-preset', {}),
        /Unknown preset/,
      );
    });
  });

  // Final cleanup for the whole file
  it('cleanup test fixtures', () => {
    closeDb();
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
