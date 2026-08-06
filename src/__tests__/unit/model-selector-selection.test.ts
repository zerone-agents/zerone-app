import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getModelDisplayLabel,
  isModelSelectionDefault,
  getSelectedModelOption,
  getSelectedModelOptionIndex,
} from '../../lib/model-selector-selection';

describe('model selector selection', () => {
  it('uses the chosen catalog entry when aliases share a model ID', () => {
    const options = [
      { value: 'kimi-k3', label: 'Kimi-K3', selectionId: 'kimi-k3' },
      { value: 'kimi-k3', label: 'Kimi-K3 (1M)', selectionId: 'kimi-k3-2' },
    ];
    const selectionId = 'kimi-k3-2';

    assert.equal(
      getSelectedModelOptionIndex(options, 'kimi-k3', selectionId),
      1,
    );
  });

  it('does not mark a different alias with the same model ID as the default', () => {
    assert.equal(isModelSelectionDefault({
      providerId: 'kimi',
      modelId: 'kimi-k3',
      selectionId: 'kimi-k3-2',
      defaultProviderId: 'kimi',
      defaultModelId: 'kimi-k3',
      defaultSelectionId: 'kimi-k3',
    }), false);
  });

  it('falls back to the first alias when no catalog entry is selected', () => {
    const options = [
      { value: 'kimi-k3', label: 'Kimi-K3', selectionId: 'kimi-k3' },
      { value: 'kimi-k3', label: 'Kimi-K3 (1M)', selectionId: 'kimi-k3-2' },
    ];

    assert.equal(getSelectedModelOptionIndex(options, 'kimi-k3'), 0);
  });

  it('returns the chosen alias metadata for context calculations', () => {
    const options = [
      { value: 'kimi-k3', label: 'Kimi-K3', selectionId: 'kimi-k3', contextWindow: 256000 },
      { value: 'kimi-k3', label: 'Kimi-K3 (1M)', selectionId: 'kimi-k3-2', contextWindow: 1_000_000 },
    ];

    assert.equal(
      getSelectedModelOption(
        options,
        'kimi-k3',
        'kimi-k3-2',
      )?.contextWindow,
      1_000_000,
    );
  });

  it('uses model ID as a compatibility fallback when catalog entries omit selection IDs', () => {
    const options = [
      { value: 'kimi-k3', label: 'Kimi-K3', selectionId: 'kimi-k3' },
      { value: 'kimi-k3', label: 'Kimi-K3 (1M)', selectionId: 'kimi-k3-2' },
    ];

    assert.equal(getSelectedModelOptionIndex(options, 'kimi-k3', 'missing'), 0);
  });

  it('ignores a stale selection ID when it belongs to another model', () => {
    const options = [
      { value: 'kimi-k3', label: 'Kimi-K3', selectionId: 'kimi-k3' },
      { value: 'kimi-k3', label: 'Kimi-K3 (1M)', selectionId: 'kimi-k3-2' },
      { value: 'glm-5', label: 'GLM-5', selectionId: 'glm-5' },
    ];

    const selected = getSelectedModelOption(options, 'glm-5', 'kimi-k3-2');

    assert.equal(selected?.value, 'glm-5');
    assert.equal(selected?.label, 'GLM-5');
  });

  it('uses the cached display name before catalog options load', () => {
    assert.equal(
      getModelDisplayLabel(undefined, 'Kimi-K3 (1M)', 'kimi-k3'),
      'Kimi-K3 (1M)',
    );
  });

  it('does not display a catalog fallback before the new-chat model is ready', () => {
    assert.equal(
      getModelDisplayLabel({ label: 'Default Model' }, undefined, ''),
      '',
    );
  });

  it('prefers the catalog display name over the cached value', () => {
    assert.equal(
      getModelDisplayLabel({ label: 'Kimi-K3' }, 'Kimi-K3 (1M)', 'kimi-k3'),
      'Kimi-K3',
    );
  });

  it('falls back to the model ID when no display metadata exists', () => {
    assert.equal(getModelDisplayLabel(undefined, undefined, 'kimi-k3'), 'kimi-k3');
  });
});
