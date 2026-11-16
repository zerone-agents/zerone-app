import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewWorkspaceMemory } from '../../lib/preview-workspace-memory';
import { workspaceProjectionPath } from '../../lib/memory/projection';

test('rejects a workspace identity change while preparing its memory projection', async () => {
  let calls = 0;
  const session = { id: 'session', working_directory: '/work/project', workspace_directory: '' };
  const resolve = async () => ++calls === 1 ? { id: 'first', canonicalPath: '/work/first' } : { id: 'second', canonicalPath: '/work/second' };
  await assert.rejects(previewWorkspaceMemory(session, workspaceProjectionPath('first'), { resolveWorkspace: resolve, readContent: () => 'private' }), /changed/i);
});

test('only projects the session workspace and does not read a different projection', async () => {
  let reads = 0;
  const session = { id: 'session', working_directory: '/work/project', workspace_directory: '' };
  const resolve = async () => ({ id: 'one', canonicalPath: '/work/project' });
  const dependencies = { resolveWorkspace: resolve, readContent: () => { reads++; return 'memory'; } };
  assert.equal(await previewWorkspaceMemory(session, workspaceProjectionPath('other'), dependencies), undefined);
  assert.equal(reads, 0);
  assert.equal((await previewWorkspaceMemory(session, workspaceProjectionPath('one'), dependencies))?.toString(), 'memory');
});
