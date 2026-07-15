import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { syncProviderCatalogRemotely } from '../../lib/provider-catalog-client';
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
  it('replaces a masked catalog key with the revealed key before local sync', async () => {
    const revealCalls: number[] = [];
    let syncedPresets: RemoteProviderPreset[] = [];
    globalThis.window = {
      electronAPI: {
        agents: {
          fetch: async () => ({ ok: true, status: 200, data: { success: true, data: [preset] } }),
          revealProviderKey: async (providerId: number) => {
            revealCalls.push(providerId);
            return { ok: true, status: 200, data: { success: true, data: { apiKey: 'sk-full-key' } } };
          },
        },
      },
    } as unknown as typeof window;
    globalThis.fetch = async (_input, init) => {
      syncedPresets = JSON.parse(String(init?.body)).presets as RemoteProviderPreset[];
      return new Response(null, { status: 200 });
    };

    assert.equal(await syncProviderCatalogRemotely(), true);
    assert.deepEqual(revealCalls, [1]);
    assert.equal(syncedPresets[0].lockedApiKey, 'sk-full-key');
  });

  it('keeps the catalog key when a provider reveal fails', async () => {
    let syncedPresets: RemoteProviderPreset[] = [];
    globalThis.window = {
      electronAPI: {
        agents: {
          fetch: async () => ({ ok: true, status: 200, data: { success: true, data: [preset] } }),
          revealProviderKey: async () => ({ ok: false, status: 403, data: null }),
        },
      },
    } as unknown as typeof window;
    globalThis.fetch = async (_input, init) => {
      syncedPresets = JSON.parse(String(init?.body)).presets as RemoteProviderPreset[];
      return new Response(null, { status: 200 });
    };

    assert.equal(await syncProviderCatalogRemotely(), true);
    assert.equal(syncedPresets[0].lockedApiKey, preset.lockedApiKey);
  });
});
