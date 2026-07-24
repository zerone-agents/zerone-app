import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowMemoryInitialLoader } from '../../components/memory/memory-list-state';

describe('memory list loading state', () => {
  it('does not insert the initial loader while refreshing existing records', () => {
    assert.equal(shouldShowMemoryInitialLoader(true, 1), false);
  });

  it('shows the initial loader before the first record load', () => {
    assert.equal(shouldShowMemoryInitialLoader(true, 0), true);
  });
});
