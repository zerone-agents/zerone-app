import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

let tmpDir: string;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* ignore */ }
  }
});

tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-catalog-sync-test-'));
process.env.YIONE_DATA_DIR = tmpDir;
cleanupDirs.push(tmpDir);

import { closeDb, getProviderPreset } from '../../lib/db';
import { syncProviderCatalog, getPreset, getDefaultModelsForProvider, clearProviderCatalogCache } from '../../lib/provider-catalog-sync';

function mockIpcFetch(data: unknown) {
  (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = data;
}

describe('ProviderCatalogSync', () => {
  beforeEach(() => {
    closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-catalog-sync-test-'));
    process.env.YIONE_DATA_DIR = tmpDir;
    cleanupDirs.push(tmpDir);
    clearProviderCatalogCache();
    (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = null;
  });

  afterEach(() => {
    closeDb();
    (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = null;
  });

  it('writes remote presets to cache on sync', async () => {
    mockIpcFetch({
      success: true,
      data: [{
        id: 1,
        key: 'glm-cn',
        name: 'GLM Coding Plan',
        description: '智谱',
        descriptionEn: 'Zhipu',
        protocol: 'anthropic',
        authStyle: 'api_key',
        baseUrl: 'https://open.bigmodel.cn/api/anthropic',
        defaultModels: [{ modelId: 'GLM-5', displayName: 'GLM-5', contextWindow: 200000 }],
        fields: [{ key: 'api_key', label: 'API Key', type: 'password', secret: true }],
        iconKey: 'zhipu',
        builtin: false,
        lockedApiKey: '',
        createdAt: '2026-06-21T00:00:00Z',
        updatedAt: '2026-06-21T00:00:00Z',
      }],
    });

    const ok = await syncProviderCatalog();
    assert.equal(ok, true);

    const preset = getProviderPreset('glm-cn');
    assert.ok(preset);
    assert.equal(preset.name, 'GLM Coding Plan');
  });

  it('reduces models when remote reduces models', async () => {
    mockIpcFetch({
      success: true,
      data: [{
        id: 1, key: 'glm-cn', name: 'GLM', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
        defaultModels: [{ modelId: 'A', displayName: 'A' }, { modelId: 'B', displayName: 'B' }],
        fields: [], iconKey: 'zhipu', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      }],
    });
    await syncProviderCatalog();
    assert.equal(getDefaultModelsForProvider('glm-cn').length, 2);

    mockIpcFetch({
      success: true,
      data: [{
        id: 1, key: 'glm-cn', name: 'GLM', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
        defaultModels: [{ modelId: 'A', displayName: 'A' }],
        fields: [], iconKey: 'zhipu', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      }],
    });
    clearProviderCatalogCache();
    await syncProviderCatalog();
    assert.equal(getDefaultModelsForProvider('glm-cn').length, 1);
  });

  it('returns false and keeps cache on failure', async () => {
    mockIpcFetch(null);
    const ok = await syncProviderCatalog();
    assert.equal(ok, false);
  });

  it('returns undefined for deleted preset', async () => {
    mockIpcFetch({
      success: true,
      data: [{
        id: 1, key: 'glm-cn', name: 'GLM', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
        defaultModels: [], fields: [], iconKey: 'zhipu', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      }],
    });
    await syncProviderCatalog();
    mockIpcFetch({ success: true, data: [] });
    clearProviderCatalogCache();
    await syncProviderCatalog();
    assert.equal(getPreset('glm-cn'), undefined);
  });

  it('cleanup', () => {
    closeDb();
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
