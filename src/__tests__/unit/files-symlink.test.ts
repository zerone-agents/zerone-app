import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { scanDirectory } from '../../lib/files';

test('scanDirectory displays a symlink to a directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-tree-symlink-'));
  try {
    const target = path.join(root, 'target');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'SKILL.md'), 'content');
    fs.symlinkSync(target, path.join(root, 'linked-skill'), 'dir');

    const tree = await scanDirectory(root, 2);
    const link = tree.find((node) => node.name === 'linked-skill');
    assert.equal(link?.type, 'directory');
    assert.equal(link?.isSymlink, true);
    assert.deepEqual(link?.children?.map((node) => node.name), ['SKILL.md']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
