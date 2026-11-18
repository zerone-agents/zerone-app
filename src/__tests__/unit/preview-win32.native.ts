import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { ScopedFileOpener } from '../../lib/preview-posix-read';
import { scopedIo } from '../../lib/preview-scoped-io';

const isWindows = process.platform === 'win32';
const modulePath = process.env.PREVIEW_NATIVE_TEST_MODULE ?? path.resolve('native/build/Release/preview_scoped.node');
/* Loaded lazily so the suite can be imported (and skipped) on other platforms. */
function loadNative(): ScopedFileOpener & { openRootHandle?: (root: string) => number } {
  const require = createRequire(import.meta.url);
  return require(modulePath);
}

describe('Windows scoped preview native binding', { skip: !isWindows }, () => {
  it('opens an authorized root and returns an fd whose identity matches fs.stat', async () => {
    const native = loadNative();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const fd = native.openRootHandle!(dir);
      let byHandle;
      try {
        byHandle = await scopedIo.fstat(fd);
      } finally {
        scopedIo.closeSync(fd);
      }
      const byPath = fs.statSync(dir, { bigint: true });
      assert.equal(byHandle.isDirectory, true);
      assert.equal(byHandle.dev === byPath.dev && byHandle.ino === byPath.ino, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a junction root even though fd-based fstat cannot see the reparse flag', () => {
    const native = loadNative();
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const target = path.join(parent, 'target');
      fs.mkdirSync(target);
      const link = path.join(parent, 'junction-root');
      fs.symlinkSync(target, link, 'junction');
      assert.throws(() => native.openRootHandle!(link), /Unable to open authorized root/);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('refuses non-canonical and relative roots', () => {
    const native = loadNative();
    assert.throws(() => native.openRootHandle!(String.raw`\\?\C:\Windows`), /Invalid scoped root request/);
    assert.throws(() => native.openRootHandle!('relative/path'), /Invalid scoped root request/);
    assert.throws(() => native.openRootHandle!(''), /Invalid scoped root request/);
  });
});
