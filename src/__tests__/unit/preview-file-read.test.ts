import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { readPreviewFile } from '../../lib/preview-file-read';

describe('bounded preview file read', () => {
  it('reads scoped files and rejects lexical and symlink escapes', async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), 'preview-read-'));
    const root = path.join(parent, 'root');
    try {
      await mkdir(root);
      await writeFile(path.join(root, 'ok.txt'), 'ok');
      await writeFile(path.join(parent, 'outside.txt'), 'outside');
      await symlink(parent, path.join(root, 'link'));
      assert.equal((await readPreviewFile(root, path.join(root, 'ok.txt'))).toString(), 'ok');
      await assert.rejects(readPreviewFile(root, path.join(parent, 'outside.txt')));
      await assert.rejects(readPreviewFile(root, path.join(root, 'link', 'outside.txt')));
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
  it('rejects files larger than 10 MiB', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'preview-size-'));
    try {
      const file = path.join(root, 'large.bin');
      await writeFile(file, Buffer.alloc(10 * 1024 * 1024 + 1));
      await assert.rejects(readPreviewFile(root, file), RangeError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
