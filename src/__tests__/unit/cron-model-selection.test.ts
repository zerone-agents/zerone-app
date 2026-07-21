import assert from 'node:assert/strict';
import test from 'node:test';
import { getCronModelSelectionValue } from '@/lib/cron/model-selection';

test('cron model selection values distinguish catalog variants with the same model ID', () => {
  const first = getCronModelSelectionValue('provider-a', 'k3-stable');
  const second = getCronModelSelectionValue('provider-a', 'k3-preview');

  assert.notEqual(first, second);
});

test('cron model selection values preserve provider and model IDs containing separators', () => {
  assert.equal(
    getCronModelSelectionValue('provider::a', 'selection::k3'),
    '["provider::a","selection::k3"]',
  );
});
