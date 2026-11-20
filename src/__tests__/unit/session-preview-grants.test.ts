import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm, realpath, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { FileAccessGrantRegistry } from '../../lib/file-access-grants';
import { SessionPreviewGrantService } from '../../lib/session-preview-grants';
import { loadPreviewNativeBinding } from '../../lib/preview-native-loader';
import type { ScopedFileOpener } from '../../lib/preview-posix-read';

/* win32 anchors roots through the native binding (TS-side integration coverage
 * for openRootHandle); posix uses its own fs.open path and passes nothing.
 * Asymmetry: this file needs a built binding on win32 (npm run build:preview-native),
 * while on posix it does not depend on the binding at all. */
const testOpener: (ScopedFileOpener & { openRootHandle?: (root: string) => number }) | undefined =
  process.platform === 'win32' ? loadPreviewNativeBinding() : undefined;

describe('session preview grants', () => {
  const parent = mkdtemp(path.join(os.tmpdir(), 'preview-grants-'));
  after(async () => rm(await parent, { recursive: true, force: true }));
  it('uses only stored session roots and rejects sibling and symlink escapes', async () => {
    const base = await parent;
    const project = path.join(base, 'project');
    const workspace = path.join(base, 'workspace');
    const sibling = path.join(base, 'project-other');
    await Promise.all([mkdir(project), mkdir(workspace), mkdir(sibling)]);
    await writeFile(path.join(project, 'a.txt'), 'a');
    await writeFile(path.join(workspace, 'b.txt'), 'b');
    await writeFile(path.join(sibling, 'secret'), 's');
    /* Junctions are reparse points too and require no privilege on Windows,
     * so the escape case runs unconditionally there. */
    await symlink(sibling, path.join(project, 'link'), process.platform === 'win32' ? 'junction' : undefined);
    const session = { id: 'one', working_directory: project, workspace_directory: workspace };
    const service = new SessionPreviewGrantService(new FileAccessGrantRegistry(), id => id === session.id ? session : undefined, testOpener);
    const a = await service.issue('one', path.join(project, 'a.txt'));
    const b = await service.issue('one', path.join(workspace, 'b.txt'));
    assert.equal((await service.resolve(a, 'one'))?.root, await realpath(project));
    assert.equal((await service.resolve(b, 'one'))?.root, await realpath(workspace));
    assert.equal(await service.resolve(a, 'other'), undefined);
    await assert.rejects(service.issue('one', path.join(sibling, 'secret')), /scope/i);
    await assert.rejects(service.issue('one', path.join(project, 'link', 'secret')), /scope/i);
    await assert.rejects(service.issue('unknown', path.join(project, 'a.txt')), /session/i);
  });
  it('revokes access if the session disappears or its root changes', async () => {
    const root = path.join(await parent, 'revocation');
    await mkdir(root);
    await writeFile(path.join(root, 'file'), 'x');
    let session: { id: string; working_directory: string; workspace_directory: string } | undefined = { id: 'two', working_directory: root, workspace_directory: '' };
    const service = new SessionPreviewGrantService(new FileAccessGrantRegistry(), id => id === session?.id ? session : undefined, testOpener);
    const token = await service.issue('two', path.join(root, 'file'));
    session.working_directory = path.join(await parent, 'project-other');
    assert.equal(await service.resolve(token, 'two'), undefined);
    session.working_directory = root;
    assert.equal(await service.resolve(token, 'two'), undefined);
    session = undefined;
    assert.equal(await service.resolve(token, 'two'), undefined);
  });
  it('revokes a grant if the same root path is replaced with another directory', async () => {
    const root = path.join(await parent, 'identity');
    await mkdir(root);
    await writeFile(path.join(root, 'file'), 'original');
    const session = { id: 'three', working_directory: root, workspace_directory: '' };
    const service = new SessionPreviewGrantService(new FileAccessGrantRegistry(), id => id === session.id ? session : undefined, testOpener);
    const token = await service.issue('three', path.join(root, 'file'));
    const original = await stat(root, { bigint: true });
    const grant = await service.resolve(token, 'three');
    assert.deepEqual(grant?.rootIdentity, { device: original.dev, inode: original.ino });
    await rename(root, root + '-old');
    await mkdir(root);
    await writeFile(path.join(root, 'file'), 'replacement');
    assert.equal(await service.resolve(token, 'three'), undefined);
  });
  it('fails closed without the native binding on Windows', async () => {
    if (process.platform !== 'win32') return;
    const root = path.join(await parent, 'no-opener');
    await mkdir(root);
    await writeFile(path.join(root, 'x.txt'), 'x');
    const session = { id: 'no-opener', working_directory: root, workspace_directory: '' };
    const service = new SessionPreviewGrantService(new FileAccessGrantRegistry(), id => id === session.id ? session : undefined);
    await assert.rejects(() => service.issue('no-opener', path.join(root, 'x.txt')), /binding is required/);
  });
});
