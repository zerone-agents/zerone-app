import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { getPreset } from '../../lib/provider-catalog';
import { syncProviderCatalog, clearProviderCatalogCache } from '../../lib/provider-catalog-sync';
import { closeDb } from '../../lib/db';

let tmpDir: string;
const originalDataDir = process.env.YIONE_DATA_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* ignore */ }
  }
});

async function seedPresetCache() {
  (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = {
    success: true,
    data: [
      {
        id: 1, key: 'glm-cn', name: 'GLM Coding Plan', description: '智谱', descriptionEn: 'Zhipu',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: 'https://open.bigmodel.cn/api/anthropic',
        defaultModels: [{ modelId: 'GLM-5-Turbo', displayName: 'GLM-5-Turbo', contextWindow: 200000 }],
        fields: [{ key: 'api_key', label: 'API Key', type: 'password', secret: true }],
        iconKey: 'zhipu', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      },
      {
        id: 2, key: 'anthropic-thirdparty', name: 'Anthropic', description: '', descriptionEn: '',
        protocol: 'anthropic', authStyle: 'api_key', baseUrl: '',
        defaultModels: [], fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'api_key', label: 'API Key', type: 'password', secret: true }],
        iconKey: 'anthropic', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      },
      {
        id: 3, key: 'openai-thirdparty', name: 'OpenAI Compatible', description: '', descriptionEn: '',
        protocol: 'openai', authStyle: 'auth_token', baseUrl: '',
        defaultModels: [], fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'api_key', label: 'API Key', type: 'password', secret: true }],
        iconKey: 'openai', builtin: false, lockedApiKey: '',
        createdAt: '', updatedAt: '',
      },
    ],
  };
  clearProviderCatalogCache();
  await syncProviderCatalog();
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-provider-test-connection-test-'));
  process.env.YIONE_DATA_DIR = tmpDir;
  cleanupDirs.push(tmpDir);
  await seedPresetCache();
});

after(() => {
  closeDb();
  (globalThis as Record<string, unknown>).__MOCK_IPC_FETCH = null;
  if (originalDataDir === undefined) {
    delete process.env.YIONE_DATA_DIR;
  } else {
    process.env.YIONE_DATA_DIR = originalDataDir;
  }
});

describe('Provider Test Connection — catalog resolution', () => {
  it('resolves anthropic protocol for glm-cn preset', () => {
    const preset = getPreset('glm-cn');
    assert.ok(preset);
    assert.equal(preset.protocol, 'anthropic');
    assert.equal(preset.authStyle, 'api_key');
    assert.ok(preset.baseUrl);
  });

  it('resolves openai protocol for openai-thirdparty preset', () => {
    const preset = getPreset('openai-thirdparty');
    assert.ok(preset);
    assert.equal(preset.protocol, 'openai');
    assert.equal(preset.authStyle, 'auth_token');
  });

  it('has no default models for thirdparty presets', () => {
    const anthropicPreset = getPreset('anthropic-thirdparty');
    assert.ok(anthropicPreset);
    assert.equal(anthropicPreset.defaultModels.length, 0);

    const openaiPreset = getPreset('openai-thirdparty');
    assert.ok(openaiPreset);
    assert.equal(openaiPreset.defaultModels.length, 0);
  });

  it('uses preset default model when available', () => {
    const preset = getPreset('glm-cn');
    assert.ok(preset);
    assert.ok(preset.defaultModels.length > 0);
    assert.equal(preset.defaultModels[0].modelId, 'GLM-5-Turbo');
  });

  it('cleans trailing slashes from base URL', () => {
    const url = 'https://api.example.com///';
    const cleaned = url.replace(/\/+$/, '');
    assert.equal(cleaned, 'https://api.example.com');
  });

  it('constructs anthropic endpoint correctly', () => {
    const preset = getPreset('glm-cn');
    assert.ok(preset);
    const baseUrl = preset.baseUrl.replace(/\/+$/, '');
    const endpoint = `${baseUrl}/v1/messages`;
    assert.ok(endpoint.startsWith('https://'));
    assert.ok(endpoint.endsWith('/v1/messages'));
  });

  it('constructs openai endpoint correctly', () => {
    const preset = getPreset('openai-thirdparty');
    assert.ok(preset);
    const baseUrl = 'https://api.openai.com/v1'.replace(/\/+$/, '');
    const endpoint = `${baseUrl}/chat/completions`;
    assert.equal(endpoint, 'https://api.openai.com/v1/chat/completions');
  });
});
