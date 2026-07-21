import assert from 'node:assert/strict';
import test from 'node:test';
import { getCronModelSelectionValue } from '@/lib/cron/model-selection';

test('cron model selection values distinguish identical model names from different providers', () => {
  const first = getCronModelSelectionValue('provider-a', 'k3');
  const second = getCronModelSelectionValue('provider-b', 'k3');

  assert.notEqual(first, second);
});

test('cron model selection values preserve provider and model IDs containing separators', () => {
  assert.equal(
    getCronModelSelectionValue('provider::a', 'model::k3'),
    '["provider::a","model::k3"]',
  );
});
