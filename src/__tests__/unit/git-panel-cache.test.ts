import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  clearGitPanelCache,
  getGitPanelCache,
  updateGitPanelCache,
} from '../../lib/git-panel-cache';
import {
  createDirectoryRequestGuard,
  createLatestDirectoryRequestGuard,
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

  it('binds rendered status and its directory in one state value', () => {
    const panel = readFileSync('src/components/chat/SessionGitPanel.tsx', 'utf8');
    assert.match(panel, /setStatusState\(\{ directory: requestDirectory, status: nextStatus \}\)/);
    assert.match(panel, /statusState\.directory === directory \? statusState\.status : null/);
    assert.doesNotMatch(panel, /statusDirectory|getVisibleGitStatus/);
  });

  it('rejects an old A response after switching from A to B and back to A', () => {
    const guard = createDirectoryRequestGuard('/repo-a');
    const firstA = guard.capture();

    guard.update('/repo-b');
    const requestB = guard.capture();
    guard.update('/repo-a');
    const secondA = guard.capture();

    assert.equal(guard.accepts(firstA), false);
    assert.equal(guard.accepts(requestB), false);
    assert.equal(guard.accepts(secondA), true);
  });

  it('accepts only the latest status request within one directory', () => {
    const guard = createLatestDirectoryRequestGuard('/repo-a');
    const first = guard.capture();
    const second = guard.capture();

    assert.equal(guard.accepts(first), false);
    assert.equal(guard.accepts(second), true);
  });

  it('uses the workspace directory when a session has no working directory', () => {
    assert.equal(resolveSessionDirectory('', '/workspace-only'), '/workspace-only');

    const panel = readFileSync('src/components/chat/SessionGitPanel.tsx', 'utf8');
    assert.match(panel, /resolveSessionDirectory\(workingDirectory, workspaceDirectory\)/);
    assert.doesNotMatch(panel, /getGitPanelCache\(workingDirectory\)/);
  });

  it('guards status and commit-file responses with their request directory', () => {
    const panel = readFileSync('src/components/chat/SessionGitPanel.tsx', 'utf8');
    const statusGuards = panel.match(/statusRequestGuardRef\.current\.accepts\(request\)/g) ?? [];
    const commitGuards = panel.match(/requestGuardRef\.current\.accepts\(request\)/g) ?? [];

    assert.equal(statusGuards.length, 1);
    assert.equal(commitGuards.length, 2);
  });
});
