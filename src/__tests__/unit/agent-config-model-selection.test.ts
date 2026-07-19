import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveSelectedModelContextWindow } from '../../lib/agent-client/resolve-config';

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
