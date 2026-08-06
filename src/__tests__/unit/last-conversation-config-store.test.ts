import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createLastConversationConfigStore } from '../../lib/last-conversation-config-store';
import type { LastConversationConfig } from '../../types';

const savedConfig: LastConversationConfig = {
  agentId: 'agent-a',
  providerId: 'provider-a',
  modelSelectionId: 'model-a',
  model: 'model-a',
  effort: 'high',
  permissionProfile: 'relaxed',
  updatedAt: '2026-08-05 12:00:00',
};

test('bootstraps the shared snapshot only once', async () => {
  let loads = 0;
  const store = createLastConversationConfigStore({
    load: async () => {
      loads += 1;
      return savedConfig;
    },
    persist: async (config) => ({ ...config, effort: config.effort ?? '', updatedAt: savedConfig.updatedAt }),
  });

  await Promise.all([store.bootstrap(), store.bootstrap()]);

  assert.equal(loads, 1);
  assert.deepEqual(store.getSnapshot(), { loaded: true, config: savedConfig });
});

test('publishes a replacement synchronously before persistence completes', async () => {
  let finishPersist: ((config: LastConversationConfig) => void) | undefined;
  const store = createLastConversationConfigStore({
    load: async () => savedConfig,
    persist: (config) => new Promise((resolve) => {
      finishPersist = () => resolve({ ...config, effort: config.effort ?? '', updatedAt: '2026-08-05 12:01:00' });
    }),
  });
  await store.bootstrap();

  const pending = store.replace({
    agentId: 'agent-b',
    providerId: 'provider-b',
    modelSelectionId: 'model-b',
    model: 'model-b',
    effort: undefined,
    permissionProfile: 'default',
  });

  assert.equal(store.getSnapshot().config?.agentId, 'agent-b');
  assert.equal(store.getSnapshot().config?.model, 'model-b');

  finishPersist?.(store.getSnapshot().config!);
  await pending;
  assert.equal(store.getSnapshot().config?.updatedAt, '2026-08-05 12:01:00');
});

test('updates the shared snapshot without duplicating session persistence', async () => {
  let persists = 0;
  const store = createLastConversationConfigStore({
    load: async () => savedConfig,
    persist: async (config) => {
      persists += 1;
      return { ...config, effort: config.effort ?? '', updatedAt: savedConfig.updatedAt };
    },
  });
  await store.bootstrap();

  store.update({
    ...savedConfig,
    permissionProfile: 'full_access',
  });

  assert.equal(store.getSnapshot().config?.permissionProfile, 'full_access');
  assert.equal(persists, 0);
});

test('does not let a late bootstrap overwrite a newer in-memory selection', async () => {
  let finishLoad: ((config: LastConversationConfig) => void) | undefined;
  const store = createLastConversationConfigStore({
    load: () => new Promise((resolve) => { finishLoad = resolve; }),
    persist: async (config) => ({ ...config, effort: config.effort ?? '', updatedAt: savedConfig.updatedAt }),
  });

  const bootstrap = store.bootstrap();
  store.update({
    ...savedConfig,
    agentId: 'agent-new',
  });
  finishLoad?.(savedConfig);
  await bootstrap;

  assert.equal(store.getSnapshot().config?.agentId, 'agent-new');
});
