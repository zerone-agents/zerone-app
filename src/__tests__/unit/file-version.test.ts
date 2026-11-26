import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileVersion } from '../../lib/file-version';

describe('file version', () => {
  it('detects same-size edits and replacement with identical contents', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'preview-version-'));
    try {
      const file = path.join(dir, 'file.txt');
      await writeFile(file, 'first');
      const original = await readFileVersion(file);
      await writeFile(file, 'other');
      const edited = await readFileVersion(file);
      assert.notEqual(edited.version, original.version);
      const replacement = path.join(dir, 'new.txt');
      await writeFile(replacement, 'other');
      await rename(replacement, file);
      assert.notEqual((await readFileVersion(file)).version, edited.version);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
