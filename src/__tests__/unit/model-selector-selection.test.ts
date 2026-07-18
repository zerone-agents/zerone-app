import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getModelOptionKey,
  getSelectedModelOption,
  getSelectedModelOptionIndex,
} from '../../lib/model-selector-selection';

describe('model selector selection', () => {
  it('uses the chosen catalog entry when aliases share a model ID', () => {
    const options = [
      { value: 'kimi-k3', label: 'Kimi-K3' },
      { value: 'kimi-k3', label: 'Kimi-K3 (1M)' },
    ];
    const selectedOptionKey = getModelOptionKey('kimi', 'kimi-k3', 1);

    assert.equal(
      getSelectedModelOptionIndex(options, 'kimi', 'kimi-k3', selectedOptionKey),
      1,
    );
  });

  it('falls back to the first alias when no catalog entry is selected', () => {
    const options = [
      { value: 'kimi-k3', label: 'Kimi-K3' },
      { value: 'kimi-k3', label: 'Kimi-K3 (1M)' },
    ];

    assert.equal(getSelectedModelOptionIndex(options, 'kimi', 'kimi-k3'), 0);
  });

  it('returns the chosen alias metadata for context calculations', () => {
    const options = [
      { value: 'kimi-k3', label: 'Kimi-K3', contextWindow: 256000 },
      { value: 'kimi-k3', label: 'Kimi-K3 (1M)', contextWindow: 1_000_000 },
    ];

    assert.equal(
      getSelectedModelOption(
        options,
        'kimi',
        'kimi-k3',
        getModelOptionKey('kimi', 'kimi-k3', 1),
      )?.contextWindow,
      1_000_000,
    );
  });
});
