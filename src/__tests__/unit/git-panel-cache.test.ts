import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearGitPanelCache,
  getGitPanelCache,
  updateGitPanelCache,
} from '../../lib/git-panel-cache';

describe('git panel directory cache', () => {
  beforeEach(() => clearGitPanelCache());

  it('restores the complete panel state for another session in the same directory', () => {
    updateGitPanelCache('/repo', {
      status: { isRepo: true, branch: 'main' } as never,
      expandedCommit: 'abc1234',
      commitFiles: { '/repo:abc1234': [{ path: 'README.md', status: 'M' }] as never },
      commitErrors: { '/repo:abc1234': false },
    });

    assert.deepEqual(getGitPanelCache('/repo'), {
      status: { isRepo: true, branch: 'main' },
      expandedCommit: 'abc1234',
      commitFiles: { '/repo:abc1234': [{ path: 'README.md', status: 'M' }] },
      commitErrors: { '/repo:abc1234': false },
    });
  });

  it('keeps state isolated between directories', () => {
    updateGitPanelCache('/repo-a', { expandedCommit: 'aaaaaaa' });

    assert.equal(getGitPanelCache('/repo-a').expandedCommit, 'aaaaaaa');
    assert.equal(getGitPanelCache('/repo-b').expandedCommit, null);
    assert.equal(getGitPanelCache('/repo-b').status, null);
  });
});
