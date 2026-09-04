import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  clearGitPanelCache,
  getGitPanelCache,
  getVisibleGitStatus,
  updateGitPanelCache,
} from '../../lib/git-panel-cache';
import {
  createDirectoryRequestGuard,
  resolveSessionDirectory,
} from '../../lib/session-directory';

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

  it('hides status that belongs to the previous directory', () => {
    const status = { isRepo: true, branch: 'main' } as never;

    assert.equal(getVisibleGitStatus('/repo-b', '/repo-a', status), null);
    assert.equal(getVisibleGitStatus('/repo-b', '/repo-b', status), status);

    const panel = readFileSync('src/components/chat/SessionGitPanel.tsx', 'utf8');
    assert.match(panel, /getVisibleGitStatus\(directory, statusDirectory, status\)/);
  });

  it('rejects a response after the active directory changes', () => {
    const guard = createDirectoryRequestGuard('/repo-a');

    guard.update('/repo-b');

    assert.equal(guard.accepts('/repo-a'), false);
    assert.equal(guard.accepts('/repo-b'), true);
  });

  it('uses the workspace directory when a session has no working directory', () => {
    assert.equal(resolveSessionDirectory('', '/workspace-only'), '/workspace-only');

    const panel = readFileSync('src/components/chat/SessionGitPanel.tsx', 'utf8');
    assert.match(panel, /resolveSessionDirectory\(workingDirectory, workspaceDirectory\)/);
    assert.doesNotMatch(panel, /getGitPanelCache\(workingDirectory\)/);
  });

  it('guards status and commit-file responses with their request directory', () => {
    const panel = readFileSync('src/components/chat/SessionGitPanel.tsx', 'utf8');
    const guards = panel.match(/requestGuardRef\.current\.accepts\(requestDirectory\)/g) ?? [];

    assert.equal(guards.length, 3);
  });
});
