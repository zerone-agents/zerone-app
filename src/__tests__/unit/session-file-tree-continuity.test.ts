import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { resolveSessionDirectory } from '../../lib/session-directory';

test('session directory identity uses the same precedence as the file tree', () => {
  assert.equal(resolveSessionDirectory('/repo', '/workspace'), '/repo');
  assert.equal(resolveSessionDirectory('', '/workspace'), '/workspace');
  assert.equal(resolveSessionDirectory('', ''), '');
});

test('switching sessions preserves the file tree until the effective directory changes', () => {
  const page = readFileSync('src/app/chat/[id]/page.tsx', 'utf8');
  const fileTree = readFileSync('src/components/project/FileTree.tsx', 'utf8');

  assert.doesNotMatch(page, /setWorkingDirectory\(''\)/);
  assert.doesNotMatch(page, /setWorkspaceDirectory\(''\)/);
  assert.doesNotMatch(page, /dispatchEvent\(new Event\('refresh-file-tree'\)\)/);
  assert.match(page, /resolveSessionDirectory/);
  assert.match(fileTree, /resolveSessionDirectory\(workingDirectory, workspaceDirectory\)/);
  assert.match(fileTree, /<DirectoryGroupContent\s+key=\{activeDirectory\}/);
  assert.doesNotMatch(fileTree, /workingDirectory \|\| workspaceDirectory/);
});
