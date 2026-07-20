import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeThemeFamilyId } from '../../lib/theme/normalize-family';

describe('normalizeThemeFamilyId', () => {
  it('migrates the retired anthropic family to default', () => {
    assert.equal(normalizeThemeFamilyId('anthropic'), 'default');
    assert.equal(normalizeThemeFamilyId('github'), 'github');
    assert.equal(normalizeThemeFamilyId(undefined), undefined);
  });
});
