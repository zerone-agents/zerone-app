import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveAutoCompactionRetention, resolveSelectedModelContextWindow } from '../../lib/agent-client/resolve-config';

test('automatic compaction retention follows the selected window with an exact 1M boundary', () => {
  for (const window of [128_000, 256_000, 999_999]) {
    assert.deepEqual(resolveAutoCompactionRetention('kimi-k3', window), {
      autoCompactionProtectedQueries: 2, autoCompactionToolProtectedQueries: 1,
    });
  }
  for (const window of [1_000_000, 2_000_000]) {
    assert.deepEqual(resolveAutoCompactionRetention('kimi-k3', window), {
      autoCompactionProtectedQueries: 4, autoCompactionToolProtectedQueries: 2,
    });
  }
});

test('automatic compaction retention uses SDK fallback only when selection metadata is missing', () => {
  assert.equal(resolveAutoCompactionRetention('gpt-4-1', undefined).autoCompactionProtectedQueries, 4);
  assert.equal(resolveAutoCompactionRetention('gpt-4-1', 256_000).autoCompactionProtectedQueries, 2);
  assert.equal(resolveAutoCompactionRetention(undefined, undefined).autoCompactionProtectedQueries, 2);
});

test('runtime context window resolves the persisted model selection ID before duplicate model IDs', () => {
  const availableModels = [
    { modelId: 'kimi-k3', selectionId: 'kimi-k3', displayName: 'Kimi-K3', contextWindow: 256_000 },
    { modelId: 'kimi-k3', selectionId: 'kimi-k3-2', displayName: 'Kimi-K3 (1M)', contextWindow: 1_000_000 },
  ];

  assert.equal(
    resolveSelectedModelContextWindow(availableModels, 'kimi-k3', 'kimi-k3-2'),
    1_000_000,
  );
});

test('runtime context window retains the legacy first-model-ID fallback', () => {
  const availableModels = [
    { modelId: 'kimi-k3', selectionId: 'kimi-k3', displayName: 'Kimi-K3', contextWindow: 256_000 },
    { modelId: 'kimi-k3', selectionId: 'kimi-k3-2', displayName: 'Kimi-K3 (1M)', contextWindow: 1_000_000 },
  ];

  assert.equal(resolveSelectedModelContextWindow(availableModels, 'kimi-k3', ''), 256_000);
});

test('runtime ignores a stale selection ID when the effective model changed', () => {
  const availableModels = [
    { modelId: 'kimi-k3', selectionId: 'kimi-k3', displayName: 'Kimi-K3', contextWindow: 256_000 },
    { modelId: 'kimi-k3', selectionId: 'kimi-k3-2', displayName: 'Kimi-K3 (1M)', contextWindow: 1_000_000 },
    { modelId: 'glm-5', selectionId: 'glm-5', displayName: 'GLM-5', contextWindow: 128_000 },
  ];

  assert.equal(
    resolveSelectedModelContextWindow(availableModels, 'glm-5', 'kimi-k3-2'),
    128_000,
  );
});
