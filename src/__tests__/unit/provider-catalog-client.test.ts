import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { bootstrapDefaultProvider, syncProviderCatalogRemotely } from '../../lib/provider-catalog-client';
import type { RemoteProviderPreset } from '../../types';

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;

const preset: RemoteProviderPreset = {
  id: 1,
  key: 'zerone-working-plan',
  name: 'Zerone Working Plan',
  description: '',
  descriptionEn: '',
  protocol: 'anthropic',
  authStyle: 'api_key',
  baseUrl: 'https://example.test',
  defaultModels: [],
  fields: [],
  iconKey: 'anthropic',
  builtin: true,
  lockedApiKey: 'sk-••••••••',
  createdAt: '',
  updatedAt: '',
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.window = originalWindow;
});

describe('syncProviderCatalogRemotely', () => {
  it('merges runtime keys into the catalog without calling the admin reveal endpoint', async () => {
    const ipcPaths: string[] = [];
    let revealCalls = 0;
    let syncedPresets: RemoteProviderPreset[] = [];
    let syncReason = '';
    globalThis.window = {
      electronAPI: {
        agents: {
          fetch: async (path: string) => {
            ipcPaths.push(path);
            return path === '/api/v1/providers/runtime-config'
              ? { ok: true, status: 200, data: { success: true, data: [{ id: 1, apiKey: 'sk-full-key', apiKeyStatus: 'ok' }] } }
              : { ok: true, status: 200, data: { success: true, data: [preset] } };
          },
          revealProviderKey: async () => {
            revealCalls += 1;
            return { ok: false, status: 403, data: null };
          },
        },
      },
    } as unknown as typeof window;
    globalThis.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { presets: RemoteProviderPreset[]; reason: string };
      syncedPresets = body.presets;
      syncReason = body.reason;
      return new Response(null, { status: 200 });
    };

    assert.equal(await syncProviderCatalogRemotely(), true);
    assert.deepEqual(ipcPaths, ['/api/v1/providers?type=chat', '/api/v1/providers/runtime-config']);
    assert.equal(revealCalls, 0);
    assert.equal(syncedPresets[0].lockedApiKey, 'sk-full-key');
    assert.equal(syncReason, 'unspecified');
  });

  it('only writes LLM and VLM models to the local catalog', async () => {
    let syncedPresets: RemoteProviderPreset[] = [];
    const mixedPreset: RemoteProviderPreset = {
      ...preset,
      defaultModels: [
        { modelId: 'chat-model', displayName: 'Chat', modelType: 'llm' },
        { modelId: 'vision-model', displayName: 'Vision', modelType: 'vlm' },
        { modelId: 'embedding-model', displayName: 'Embedding', modelType: 'embedding' },
        { modelId: 'ocr-model', displayName: 'OCR', modelType: 'ocr' },
      ],
    };
    globalThis.window = {
      electronAPI: {
        agents: {
          fetch: async (path: string) => path === '/api/v1/providers/runtime-config'
            ? { ok: true, status: 200, data: { success: true, data: [{ id: 1, apiKey: '', apiKeyStatus: 'none' }] } }
            : { ok: true, status: 200, data: { success: true, data: [mixedPreset] } },
        },
      },
    } as unknown as typeof window;
    globalThis.fetch = async (_input, init) => {
      syncedPresets = JSON.parse(String(init?.body)).presets as RemoteProviderPreset[];
      return new Response(null, { status: 200 });
    };

    assert.equal(await syncProviderCatalogRemotely(), true);
    assert.deepEqual(syncedPresets[0].defaultModels.map(model => model.modelId), [
      'chat-model',
      'vision-model',
    ]);
  });

  it('marks an unavailable runtime key for per-provider local preservation', async () => {
    let syncBody: {
      presets: RemoteProviderPreset[];
      preserveLockedApiKeyProviderKeys: string[];
    } | null = null;
    globalThis.window = {
      electronAPI: {
        agents: {
          fetch: async (path: string) => path === '/api/v1/providers/runtime-config'
            ? { ok: true, status: 200, data: { success: true, data: [{ id: 1, apiKey: '', apiKeyStatus: 'unavailable' }] } }
            : { ok: true, status: 200, data: { success: true, data: [preset] } },
        },
      },
    } as unknown as typeof window;
    globalThis.fetch = async (_input, init) => {
      syncBody = JSON.parse(String(init?.body));
      return new Response(null, { status: 200 });
    };

    assert.equal(await syncProviderCatalogRemotely(), true);
    const writtenSyncBody = syncBody as {
      presets: RemoteProviderPreset[];
      preserveLockedApiKeyProviderKeys: string[];
    } | null;
    assert.ok(writtenSyncBody);
    assert.deepEqual(writtenSyncBody.preserveLockedApiKeyProviderKeys, ['zerone-working-plan']);
    assert.equal(writtenSyncBody.presets[0].lockedApiKey, '');
  });

  it('rejects a masked value returned as an ok runtime key', async () => {
    let syncCalls = 0;
    globalThis.window = {
      electronAPI: {
        agents: {
          fetch: async (path: string) => path === '/api/v1/providers/runtime-config'
            ? { ok: true, status: 200, data: { success: true, data: [{ id: 1, apiKey: 'sk-a****1234', apiKeyStatus: 'ok' }] } }
            : { ok: true, status: 200, data: { success: true, data: [preset] } },
        },
      },
    } as unknown as typeof window;
    globalThis.fetch = async () => {
      syncCalls += 1;
      return new Response(null, { status: 200 });
    };

    assert.equal(await syncProviderCatalogRemotely(), false);
    assert.equal(syncCalls, 0);
  });

  it('syncs providers that intentionally have no remote key', async () => {
    let revealCalls = 0;
    let syncedPresets: RemoteProviderPreset[] = [];
    globalThis.window = {
      electronAPI: {
        agents: {
          fetch: async (path: string) => path === '/api/v1/providers/runtime-config'
            ? { ok: true, status: 200, data: { success: true, data: [{ id: 1, apiKey: '', apiKeyStatus: 'none' }] } }
            : { ok: true, status: 200, data: { success: true, data: [{ ...preset, lockedApiKey: '' }] } },
          revealProviderKey: async () => {
            revealCalls += 1;
            return { ok: false, status: 404, data: null };
          },
        },
      },
    } as unknown as typeof window;
    globalThis.fetch = async (_input, init) => {
      syncedPresets = JSON.parse(String(init?.body)).presets as RemoteProviderPreset[];
      return new Response(null, { status: 200 });
    };

    assert.equal(await syncProviderCatalogRemotely(), true);
    assert.equal(revealCalls, 0);
    assert.equal(syncedPresets[0].lockedApiKey, '');
  });

  it('synchronizes the catalog before resolving the default provider', async () => {
    const calls: string[] = [];
    const catalogPreset: RemoteProviderPreset = {
      ...preset,
      defaultModels: [{ modelId: 'GLM-5-Turbo', displayName: 'GLM 5 Turbo' }],
    };
    globalThis.window = {
      electronAPI: {
        agents: {
          fetch: async (path: string) => path === '/api/v1/providers/runtime-config'
            ? { ok: true, status: 200, data: { success: true, data: [{ id: 1, apiKey: 'sk-full-key', apiKeyStatus: 'ok' }] } }
            : { ok: true, status: 200, data: { success: true, data: [catalogPreset] } },
          revealProviderKey: async () => ({
            ok: true,
            status: 200,
            data: { success: true, data: { apiKey: 'sk-full-key' } },
          }),
        },
      },
    } as unknown as typeof window;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url === '/api/providers/sync') {
        calls.push('sync');
        return new Response(null, { status: 200 });
      }
      if (url === '/api/providers/models') {
        calls.push('models');
        return Response.json({
          groups: [{ provider_id: 'builtin-id', models: [
            { value: 'GLM-5-Turbo', selectionId: 'glm-standard' },
            { value: 'GLM-5-Turbo', selectionId: 'glm-turbo' },
          ] }],
        });
      }
      calls.push('options');
      return Response.json({ options: {
        default_model: 'GLM-5-Turbo',
        default_model_selection_id: 'glm-turbo',
        default_model_provider: 'builtin-id',
      } });
    };

    assert.deepEqual(await bootstrapDefaultProvider(), {
      model: 'GLM-5-Turbo',
      provider_id: 'builtin-id',
      model_selection_id: 'glm-turbo',
    });
    assert.deepEqual(calls, ['sync', 'models', 'options']);
  });
});
