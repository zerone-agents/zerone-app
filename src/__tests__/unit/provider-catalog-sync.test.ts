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

tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-catalog-sync-test-'));
process.env.ZERONE_DATA_DIR = tmpDir;
cleanupDirs.push(tmpDir);

import { closeDb, getProviderPreset } from '../../lib/db';
import {
  replaceProviderPresets,
  getPreset,
  getDefaultModelsForProvider,
  clearProviderCatalogCache,
} from '../../lib/provider-catalog-sync';
import type { RemoteProviderPreset } from '../../types';

const glmPreset = (overrides: Partial<RemoteProviderPreset> = {}): RemoteProviderPreset => ({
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
  ...overrides,
});

describe('ProviderCatalogSync', () => {
  beforeEach(() => {
    closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-catalog-sync-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    cleanupDirs.push(tmpDir);
    clearProviderCatalogCache();
  });

  afterEach(() => {
    closeDb();
  });

  it('writes remote presets to cache on sync', () => {
    replaceProviderPresets([glmPreset()]);

    const preset = getProviderPreset('glm-cn');
    assert.ok(preset);
    assert.equal(preset.name, 'GLM Coding Plan');
  });

  it('preserves an existing plaintext key for runtime configs that are unavailable', () => {
    replaceProviderPresets([glmPreset({ lockedApiKey: 'sk-known-good' })]);

    replaceProviderPresets(
      [glmPreset({ name: 'Updated Name', lockedApiKey: '' })],
      { preserveLockedApiKeyProviderKeys: ['glm-cn'] },
    );

    const preset = getProviderPreset('glm-cn');
    assert.ok(preset);
    assert.equal(preset.name, 'Updated Name');
    assert.equal(preset.locked_api_key, 'sk-known-good');
  });

  it('reduces models when remote reduces models', () => {
    replaceProviderPresets([glmPreset({
      defaultModels: [{ modelId: 'A', displayName: 'A' }, { modelId: 'B', displayName: 'B' }],
    })]);
    assert.equal(getDefaultModelsForProvider('glm-cn').length, 2);

    clearProviderCatalogCache();
    replaceProviderPresets([glmPreset({
      defaultModels: [{ modelId: 'A', displayName: 'A' }],
    })]);
    assert.equal(getDefaultModelsForProvider('glm-cn').length, 1);
  });

  it('preserves repeated remote model IDs for API-compatible catalog entries', () => {
    replaceProviderPresets([glmPreset({
      defaultModels: [
        { modelId: 'kimi-for-coding', displayName: 'Kimi K2.5', contextWindow: 256000 },
        { modelId: 'kimi-for-coding', displayName: 'Duplicate Kimi', contextWindow: 128000 },
        { modelId: 'glm-5', displayName: 'GLM-5', contextWindow: 200000 },
      ],
    })]);

    assert.deepEqual(getDefaultModelsForProvider('glm-cn'), [
      { modelId: 'kimi-for-coding', displayName: 'Kimi K2.5', contextWindow: 256000 },
      { modelId: 'kimi-for-coding', displayName: 'Duplicate Kimi', contextWindow: 128000 },
      { modelId: 'glm-5', displayName: 'GLM-5', contextWindow: 200000 },
    ]);
  });

  it('preserves remote model selection IDs through catalog sync', () => {
    replaceProviderPresets([glmPreset({
      defaultModels: [{ modelId: 'kimi-k3', selectionId: 'kimi-k3-2', displayName: 'Kimi K3' }],
    })]);

    assert.deepEqual(getDefaultModelsForProvider('glm-cn'), [
      { modelId: 'kimi-k3', selectionId: 'kimi-k3-2', displayName: 'Kimi K3' },
    ]);
  });

  it('removes presets that no longer exist in remote', () => {
    replaceProviderPresets([glmPreset()]);
    assert.ok(getPreset('glm-cn'));

    clearProviderCatalogCache();
    replaceProviderPresets([]);
    assert.equal(getPreset('glm-cn'), undefined);
  });

  it('handles empty remote list (clears cache)', () => {
    replaceProviderPresets([glmPreset()]);
    clearProviderCatalogCache();
    replaceProviderPresets([]);
    assert.equal(getDefaultModelsForProvider('glm-cn').length, 0);
  });

  it('cleanup', () => {
    closeDb();
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
