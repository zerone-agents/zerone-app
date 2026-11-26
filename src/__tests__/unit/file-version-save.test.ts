import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fchmodSync, fstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileVersion } from '../../lib/file-version';
import { saveVersionedFile } from '../../lib/file-version-save';

describe('versioned file saves', () => {
  const copyMetadata = (source: number, destination: number) => fchmodSync(destination, fstatSync(source).mode & 0o777);
  const directory = fs.mkdtemp(path.join(os.tmpdir(), 'versioned-save-'));
  after(async () => fs.rm(await directory, { recursive: true, force: true }));
  async function setup(name: string) {
    const file = path.join(await directory, name);
    await fs.writeFile(file, 'original');
    return { file, version: (await readFileVersion(file)).version };
  }
  it('rejects changed, replaced, and deleted files without overwriting them', async () => {
    const changed = await setup('changed');
    await fs.writeFile(changed.file, 'external');
    assert.equal((await saveVersionedFile(changed.file, 'draft', changed.version, { copyMetadata })).status, 'conflict');
    assert.equal(await fs.readFile(changed.file, 'utf8'), 'external');
    const replaced = await setup('replaced');
    await fs.rename(replaced.file, replaced.file + '.old');
    await fs.writeFile(replaced.file, 'original');
    assert.equal((await saveVersionedFile(replaced.file, 'draft', replaced.version, { copyMetadata })).status, 'conflict');
    const deleted = await setup('deleted');
    await fs.unlink(deleted.file);
    assert.equal((await saveVersionedFile(deleted.file, 'draft', deleted.version, { copyMetadata })).status, 'conflict');
  });
  it('serializes app saves and rejects a stale second writer', async () => {
    const { file, version } = await setup('concurrent');
    const results = await Promise.all([saveVersionedFile(file, 'first', version, { copyMetadata }), saveVersionedFile(file, 'second', version, { copyMetadata })]);
    assert.deepEqual(results.map(result => result.status).sort(), ['conflict', 'saved']);
  });
  it('requires a fresh token when the file changes again after a conflict', async () => {
    const { file, version } = await setup('repeated');
    await fs.writeFile(file, 'external 1');
    const conflict = await saveVersionedFile(file, 'draft', version, { copyMetadata });
    assert.equal(conflict.status, 'conflict');
    if (conflict.status !== 'conflict' || !conflict.currentVersion) throw new Error('missing conflict version');
    await fs.writeFile(file, 'external 2');
    assert.equal((await saveVersionedFile(file, 'draft', conflict.currentVersion, { copyMetadata })).status, 'conflict');
    assert.equal(await fs.readFile(file, 'utf8'), 'external 2');
  });
  it('demonstrates the residual race with a non-cooperating writer after comparison', async () => {
    const { file, version } = await setup('race');
    let externalWriteRan = false;
    const result = await saveVersionedFile(file, 'draft', version, {
      copyMetadata,
      afterFinalComparison: async () => { await fs.writeFile(file, 'external update'); externalWriteRan = true; },
    });
    assert.equal(externalWriteRan, true);
    assert.equal(result.status, 'saved');
    assert.equal(await fs.readFile(file, 'utf8'), 'draft');
  });
  it('rejects a hard-linked file instead of breaking its links', async () => {
    const { file, version } = await setup('hard-link');
    const link = file + '.link';
    await fs.link(file, link);
    await assert.rejects(saveVersionedFile(file, 'draft', version, { copyMetadata }), /hard links/i);
    assert.equal(await fs.readFile(link, 'utf8'), 'original');
    assert.equal((await fs.stat(file)).ino, (await fs.stat(link)).ino);
  });
  it('does not replace the file when metadata cannot be preserved', async () => {
    const { file, version } = await setup('metadata-failure');
    await assert.rejects(saveVersionedFile(file, 'draft', version, { copyMetadata: () => { throw new Error('copy failed'); } }), /copy failed/);
    assert.equal(await fs.readFile(file, 'utf8'), 'original');
  });
});
