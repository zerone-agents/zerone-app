import assert from 'node:assert/strict';
import { test } from 'node:test';

test('memory settings API rejects malformed input without replacing saved settings', async () => {
  const { GET, PUT } = await import('../../app/api/settings/memory/route');
  const put = (body: unknown) => PUT(new Request('http://localhost/api/settings/memory', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  assert.equal((await put({ model: null, dreamingPrompt: '', summaryPrompt: 'Keep project conventions.' })).status, 200);
  assert.equal((await put({ model: { modelId: 'unbound' }, dreamingPrompt: '', summaryPrompt: '' })).status, 400);
  const { settings } = await (await GET()).json();
  assert.equal(settings.summaryPrompt, 'Keep project conventions.');
  assert.equal(settings.model, null);
});

test('memory settings persist provider identity and reset one prompt independently', async () => {
  const { readMemorySettings, saveMemorySettings } = await import('../../lib/memory/settings');
  saveMemorySettings({
    model: { providerId: 'second-provider', modelId: 'shared-model' },
    dreamingPrompt: 'Retain durable facts.',
    summaryPrompt: '保留已确认的偏好。',
  });
  const saved = readMemorySettings();
  assert.deepEqual(saved.model, { providerId: 'second-provider', modelId: 'shared-model' });
  assert.equal(saved.dreamingPrompt, 'Retain durable facts.');
  saveMemorySettings({ ...saved, dreamingPrompt: '  \n  ' });
  assert.deepEqual(readMemorySettings(), {
    model: { providerId: 'second-provider', modelId: 'shared-model' },
    dreamingPrompt: '',
    summaryPrompt: '保留已确认的偏好。',
  });
});

test('explicit memory model stays on its selected provider and fails when removed', async () => {
  const { createProvider, upsertProviderModel, deleteProviderModel, setSetting } = await import('../../lib/db');
  const settings = await import('../../lib/memory/settings');
  const addProvider = (name: string) => createProvider({
    name, protocol: 'anthropic', base_url: 'https://example.com', api_key: 'test-key',
  });
  const first = addProvider('First');
  const second = addProvider('Second');
  setSetting('default_provider_id', first.id);
  for (const provider of [first, second]) {
    upsertProviderModel({ provider_id: provider.id, model_id: 'shared-model' });
  }
  const selected = {
    model: { providerId: second.id, modelId: 'shared-model' },
    dreamingPrompt: '', summaryPrompt: '',
  };
  assert.equal(settings.resolveMemoryModel(selected).provider?.id, second.id);
  deleteProviderModel(second.id, 'shared-model');
  assert.throws(() => settings.resolveMemoryModel(selected), settings.MemoryModelConfigurationError);
});
