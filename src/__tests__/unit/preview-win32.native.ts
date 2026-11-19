import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readVersionedScopedPreviewFile, type ScopedFileOpener } from '../../lib/preview-posix-read';
import { scopedIo } from '../../lib/preview-scoped-io';
import { saveScopedVersionedFile } from '../../lib/scoped-version-save';
import { SessionPreviewReader } from '../../lib/session-preview-reader';
import type { StoredSession } from '../../lib/session-preview-grants';
import { PREVIEW_SOURCE_MAX_BYTES, PreviewSourceLimitError } from '../../lib/preview-limits';

const isWindows = process.platform === 'win32';
const modulePath = process.env.PREVIEW_NATIVE_TEST_MODULE ?? path.resolve('native/build/Release/preview_scoped.node');
/* Loaded lazily so the suite can be imported (and skipped) on other platforms. */
function loadNative(): ScopedFileOpener & { openRootHandle?: (root: string) => number } {
  const require = createRequire(import.meta.url);
  return require(modulePath);
}

/* Symlink privilege probe: creation is EPERM without admin or Developer Mode. */
let symlinkSupport: boolean | undefined;
function canCreateSymlinks(): boolean {
  if (symlinkSupport === undefined) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-symlink-probe-'));
    try { fs.symlinkSync(dir, path.join(dir, 'probe')); symlinkSupport = true; }
    catch { symlinkSupport = false; console.error('[preview-win32] Symlink tests skipped: enable Windows Developer Mode (or run elevated) to exercise them.'); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  return symlinkSupport;
}

/* Mirrors readHandle() in scoped-version-save.ts: dev:ino: then content bytes. */
function versionOf(root: string, relative: string, native: ScopedFileOpener): string {
  const identity = fs.statSync(root, { bigint: true });
  const fd = native.openScoped(root, relative, identity.dev, identity.ino);
  try {
    const stat = scopedIo.fstatSync(fd);
    const size = Number(stat.size);
    const content = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const count = scopedIo.readSync(fd, content, offset, size - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    return createHash('sha256').update(`${stat.dev}:${stat.ino}:`).update(content.subarray(0, offset)).digest('hex');
  } finally { scopedIo.closeSync(fd); }
}

const stagingName = () => `.zerone-preview-${randomBytes(16).toString('hex')}`;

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

  it('opens a nested file through verified directory hops', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
      fs.writeFileSync(path.join(root, 'a', 'b', 'file.txt'), 'trusted');
      const identity = fs.statSync(root, { bigint: true });
      const fd = native.openScoped(root, path.join('a', 'b', 'file.txt'), identity.dev, identity.ino);
      try {
        const buffer = Buffer.alloc(7);
        assert.equal(scopedIo.readSync(fd, buffer, 0, 7, 0), 7);
        assert.equal(buffer.toString('utf8'), 'trusted');
      } finally { scopedIo.closeSync(fd); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('accepts forward slashes as component separators', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      fs.writeFileSync(path.join(root, 'file.txt'), 'x');
      const identity = fs.statSync(root, { bigint: true });
      const fd = native.openScoped(root, 'file.txt', identity.dev, identity.ino);
      scopedIo.closeSync(fd);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('returns a writable handle for openScopedWrite', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      fs.writeFileSync(path.join(root, 'file.txt'), 'old');
      const identity = fs.statSync(root, { bigint: true });
      const fd = native.openScopedWrite!(root, 'file.txt', identity.dev, identity.ino);
      try {
        scopedIo.writeSync(fd, Buffer.from('new'), 0, 3, 0);
        assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'new');
      } finally { scopedIo.closeSync(fd); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('refuses traversal, empty and dot components', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      /* Create the intermediate directory so the walk reaches '..' instead of
       * failing earlier on a missing component. */
      fs.mkdirSync(path.join(root, 'a'), { recursive: true });
      const identity = fs.statSync(root, { bigint: true });
      /* Component-level hazards → "Unsafe path component". */
      for (const bad of ['..', 'a/../b', 'a//b', '.']) {
        assert.throws(() => native.openScoped(root, bad, identity.dev, identity.ino), /component/i, bad);
      }
      /* Leading/trailing separators are a malformed request, matching the
       * POSIX "Invalid scoped file request" branch (not a component error). */
      for (const bad of ['/a', 'a/']) {
        assert.throws(() => native.openScoped(root, bad, identity.dev, identity.ino), /Invalid scoped file request/i, bad);
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('refuses an intermediate junction escape to a file outside the root', () => {
    const native = loadNative();
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const root = path.join(parent, 'root');
      const outside = path.join(parent, 'outside');
      fs.mkdirSync(path.join(root, 'real'), { recursive: true });
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'escaped.txt'), 'outside');
      fs.symlinkSync(outside, path.join(root, 'escape'), 'junction');
      const identity = fs.statSync(root, { bigint: true });
      assert.throws(() => native.openScoped(root, path.join('escape', 'escaped.txt'), identity.dev, identity.ino), /Unable to open scoped file/);
    } finally { fs.rmSync(parent, { recursive: true, force: true }); }
  });

  it('refuses a junction as the final component', () => {
    const native = loadNative();
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const root = path.join(parent, 'root');
      const outside = path.join(parent, 'outside');
      fs.mkdirSync(root, { recursive: true });
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'file.txt'), 'outside');
      fs.symlinkSync(outside, path.join(root, 'link'), 'junction');
      const identity = fs.statSync(root, { bigint: true });
      assert.throws(() => native.openScoped(root, 'link', identity.dev, identity.ino), /Unable to open scoped file/);
    } finally { fs.rmSync(parent, { recursive: true, force: true }); }
  });

  it('refuses alternate data stream syntax, reserved device names, trailing dots and spaces', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      fs.writeFileSync(path.join(root, 'file.txt'), 'x');
      const identity = fs.statSync(root, { bigint: true });
      for (const bad of ['file.txt::$DATA', 'NUL.txt', 'CON', 'file.txt.', 'file.txt ']) {
        assert.throws(() => native.openScoped(root, bad, identity.dev, identity.ino), /Unable to open scoped file|Unsafe path component/, bad);
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('refuses a changed root identity and a missing file', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const identity = fs.statSync(root, { bigint: true });
      assert.throws(() => native.openScoped(root, 'file.txt', identity.dev + BigInt(1), identity.ino), /Authorized root changed/);
      assert.throws(() => native.openScoped(root, 'missing.txt', identity.dev, identity.ino), /Unable to open scoped file/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('keeps reading through the handle when an ancestor rename is blocked by the OS', () => {
    const native = loadNative();
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const root = path.join(parent, 'root');
      fs.mkdirSync(path.join(root, 'dir'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dir', 'file.txt'), 'trusted');
      const identity = fs.statSync(root, { bigint: true });
      const fd = native.openScoped(root, path.join('dir', 'file.txt'), identity.dev, identity.ino);
      try {
        /* On Windows, renaming an ANCESTOR directory of an open handle fails
         * with EPERM regardless of FILE_SHARE_DELETE — the OS itself prevents
         * the swap. The file handle must still read correctly afterwards. */
        assert.throws(() => fs.renameSync(root, path.join(parent, 'moved')), /EPERM/);
        const buffer = Buffer.alloc(7);
        assert.equal(scopedIo.readSync(fd, buffer, 0, 7, 0), 7);
        assert.equal(buffer.toString('utf8'), 'trusted');
      } finally { scopedIo.closeSync(fd); }
    } finally { fs.rmSync(parent, { recursive: true, force: true }); }
  });

  it('refuses a file symlink at the final component', { skip: !canCreateSymlinks() }, () => {
    const native = loadNative();
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const root = path.join(parent, 'root');
      const outside = path.join(parent, 'outside');
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(outside, 'outside');
      fs.symlinkSync(outside, path.join(root, 'link.txt'));
      const identity = fs.statSync(root, { bigint: true });
      assert.throws(() => native.openScoped(root, 'link.txt', identity.dev, identity.ino), /Unable to open scoped file/);
    } finally { fs.rmSync(parent, { recursive: true, force: true }); }
  });

  it('preserves timestamps without touching destination content', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const source = path.join(root, 'source.txt');
      const destination = path.join(root, 'destination.txt');
      fs.writeFileSync(source, 'source');
      fs.writeFileSync(destination, 'dest');
      const when = new Date('2020-05-01T12:00:00Z');
      fs.utimesSync(source, when, when);
      const identity = fs.statSync(root, { bigint: true });
      const source_fd = native.openScoped(root, 'source.txt', identity.dev, identity.ino);
      const destination_fd = native.openScopedWrite!(root, 'destination.txt', identity.dev, identity.ino);
      try {
        native.copyMetadata!(source_fd, destination_fd);
        assert.equal(fs.readFileSync(destination, 'utf8'), 'dest');
        const destination_stat = fs.statSync(destination, { bigint: true });
        assert.equal(destination_stat.mtimeMs, BigInt(when.getTime()));
      } finally {
        scopedIo.closeSync(source_fd);
        scopedIo.closeSync(destination_fd);
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('preserves the read-only attribute and the DACL', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const source = path.join(root, 'source.txt');
      const destination = path.join(root, 'destination.txt');
      fs.writeFileSync(source, 'source');
      fs.writeFileSync(destination, 'dest');
      const icacls = (file: string) => {
        const run = spawnSync('icacls', [file], { encoding: 'utf8' });
        assert.equal(run.status, 0, run.stderr);
        /* Normalize: strip the path prefix and the (I) provenance marker.
         * Inherited ACEs copied by copyMetadata become explicit entries —
         * protected DACL semantics mean the ACE set must match otherwise. */
        return run.stdout.split('\n')
          .map(line => line.replace(new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), ''))
          .map(line => line.replace(/\(I\)/g, '').replace(/\s+/g, ' ').trim())
          .filter(line => line.includes(':('))
          .join('\n');
      };
      spawnSync('icacls', [source, '/grant', 'Everyone:(R)']);
      spawnSync('attrib', ['+R', source]);
      const identity = fs.statSync(root, { bigint: true });
      const source_fd = native.openScoped(root, 'source.txt', identity.dev, identity.ino);
      const destination_fd = native.openScopedWrite!(root, 'destination.txt', identity.dev, identity.ino);
      try {
        native.copyMetadata!(source_fd, destination_fd);
      } finally {
        scopedIo.closeSync(source_fd);
        scopedIo.closeSync(destination_fd);
      }
      assert.equal(icacls(source), icacls(destination), 'DACL should be preserved');
      const attrib = spawnSync('attrib', [destination], { encoding: 'utf8' });
      /* attrib prints a flag column (A=archive, R=read-only, ...) before the path. */
      assert.match(attrib.stdout, /^[A-Z\s]*R/, 'read-only attribute should be copied to destination');
    } finally {
      spawnSync('attrib', ['-R', path.join(root, 'source.txt')]);
      spawnSync('attrib', ['-R', path.join(root, 'destination.txt')]);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('classifies named streams from the trusted handle before any staging', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const identity = fs.statSync(root, { bigint: true });
      fs.writeFileSync(path.join(root, 'plain.txt'), 'x');
      fs.writeFileSync(path.join(root, 'marked.txt'), 'y');
      fs.writeFileSync(path.join(root, 'marked.txt') + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n');
      const plainFd = native.openScoped(root, 'plain.txt', identity.dev, identity.ino);
      const markedFd = native.openScoped(root, 'marked.txt', identity.dev, identity.ino);
      try {
        assert.equal(native.hasNamedStreams!(plainFd), 0, 'plain file exposes only the default stream');
        assert.equal(native.hasNamedStreams!(markedFd), 1, 'Zone.Identifier counts as a named stream');
      } finally {
        scopedIo.closeSync(plainFd);
        scopedIo.closeSync(markedFd);
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('refuses staged saves of files carrying named streams and leaves them untouched', async () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const target = path.join(root, 'file.txt');
      fs.writeFileSync(target, 'v1');
      const zone = '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/file.txt\r\n';
      fs.writeFileSync(target + ':Zone.Identifier', zone);
      const identity = fs.statSync(root, { bigint: true });
      await assert.rejects(
        () => saveScopedVersionedFile({
          native, root, relative: 'file.txt', rootDevice: identity.dev, rootInode: identity.ino,
          expectedVersion: versionOf(root, 'file.txt', native), content: Buffer.from('v2'),
          scopeStillValid: async () => true,
        }),
        /named data streams/i,
      );
      assert.equal(fs.readFileSync(target, 'utf8'), 'v1');
      assert.equal(fs.readFileSync(target + ':Zone.Identifier', 'utf8'), zone);
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.zerone-preview-')), false, 'refusal must leave no staged residue');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('refuses the commit when a named stream appears during the staging window', async () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const target = path.join(root, 'file.txt');
      fs.writeFileSync(target, 'v1');
      const identity = fs.statSync(root, { bigint: true });
      const zone = '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/file.txt\r\n';
      await assert.rejects(
        () => saveScopedVersionedFile({
          native, root, relative: 'file.txt', rootDevice: identity.dev, rootInode: identity.ino,
          expectedVersion: versionOf(root, 'file.txt', native), content: Buffer.from('v2'),
          scopeStillValid: async () => true,
          /* Simulate an external writer adding a stream after the final version
           * comparison but before the replacement commit. */
          afterFinalComparison: async () => { fs.writeFileSync(target + ':Zone.Identifier', zone); },
        }),
        /named data streams/i,
      );
      assert.equal(fs.readFileSync(target, 'utf8'), 'v1');
      assert.equal(fs.readFileSync(target + ':Zone.Identifier', 'utf8'), zone);
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.zerone-preview-')), false, 'refusal must leave no staged residue');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('re-confirms named streams after the final authorization check', async () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const target = path.join(root, 'file.txt');
      fs.writeFileSync(target, 'v1');
      const identity = fs.statSync(root, { bigint: true });
      const zone = '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/file.txt\r\n';
      let checks = 0;
      await assert.rejects(
        () => saveScopedVersionedFile({
          native, root, relative: 'file.txt', rootDevice: identity.dev, rootInode: identity.ino,
          expectedVersion: versionOf(root, 'file.txt', native), content: Buffer.from('v2'),
          /* An external writer adds the stream during the last async
           * authorization check: the stream re-check must come after it. */
          scopeStillValid: async () => {
            checks += 1;
            if (checks === 3) fs.writeFileSync(target + ':Zone.Identifier', zone);
            return true;
          },
        }),
        /named data streams/i,
      );
      assert.equal(checks, 3, 'the stream must have appeared during the final authorization check');
      assert.equal(fs.readFileSync(target, 'utf8'), 'v1');
      assert.equal(fs.readFileSync(target + ':Zone.Identifier', 'utf8'), zone);
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.zerone-preview-')), false, 'refusal must leave no staged residue');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('opens the root itself for an empty relative path and nested directories for non-empty ones', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      fs.mkdirSync(path.join(root, 'a'), { recursive: true });
      const identity = fs.statSync(root, { bigint: true });
      const root_fd = native.openScopedDirectory!(root, '', identity.dev, identity.ino);
      try {
        assert.equal(scopedIo.fstatSync(root_fd).isDirectory, true);
      } finally { scopedIo.closeSync(root_fd); }
      const nested_fd = native.openScopedDirectory!(root, 'a', identity.dev, identity.ino);
      try {
        assert.equal(scopedIo.fstatSync(nested_fd).isDirectory, true);
      } finally { scopedIo.closeSync(nested_fd); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('creates owner-only staging files and refuses non-staging names', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const identity = fs.statSync(root, { bigint: true });
      /* Grant an inheritable ACE on the parent: the protected owner-only DACL
       * on the staged file must NOT inherit it. */
      spawnSync('icacls', [root, '/grant', 'Everyone:(OI)(CI)(R)']);
      const dir_fd = native.openScopedDirectory!(root, '', identity.dev, identity.ino);
      try {
        const staged = stagingName();
        const fd = native.openChild!(dir_fd, staged, 1);
        try { scopedIo.writeSync(fd, Buffer.from('staged'), 0, 6, 0); } finally { scopedIo.closeSync(fd); }
        const run = spawnSync('icacls', [path.join(root, staged)], { encoding: 'utf8' });
        assert.equal(run.status, 0, run.stderr);
        assert.match(run.stdout, /\((F|FULL)\)/);
        assert.equal(run.stdout.trim().split('\n').filter(line => line.includes(':')).length, 1, 'exactly one ACE (owner only, parent inheritance blocked)');
        assert.throws(() => native.openChild!(dir_fd, 'plain.txt', 1), /Unable to open scoped child/);
        assert.throws(() => native.openChild!(dir_fd, '..\\escape', 0), /Unable to open scoped child/);
      } finally { scopedIo.closeSync(dir_fd); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('replaces through the opened directory handle even after its path is renamed', () => {
    const native = loadNative();
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      const root = path.join(parent, 'root');
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, 'file.txt'), 'old');
      const identity = fs.statSync(root, { bigint: true });
      const dir_fd = native.openScopedDirectory!(root, '', identity.dev, identity.ino);
      try {
        fs.renameSync(root, path.join(parent, 'moved')); /* path swap; the directory handle stays valid */
        const moved = path.join(parent, 'moved');
        const staged = stagingName();
        const stage_fd = native.openChild!(dir_fd, staged, 1);
        const target_fd = native.openChild!(dir_fd, 'file.txt', 0);
        try {
          scopedIo.writeSync(stage_fd, Buffer.from('new'), 0, 3, 0);
          native.copyMetadata!(target_fd, stage_fd);
          native.replaceChild!(dir_fd, staged, 'file.txt', stage_fd, target_fd);
          assert.equal(fs.readFileSync(path.join(moved, 'file.txt'), 'utf8'), 'new');
        } finally {
          scopedIo.closeSync(stage_fd);
          scopedIo.closeSync(target_fd);
        }
      } finally { scopedIo.closeSync(dir_fd); }
    } finally { fs.rmSync(parent, { recursive: true, force: true }); }
  });

  it('reports SCOPED_FILE_CHANGED when the target is swapped before replacement', () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      fs.writeFileSync(path.join(root, 'file.txt'), 'old');
      const identity = fs.statSync(root, { bigint: true });
      const dir_fd = native.openScopedDirectory!(root, '', identity.dev, identity.ino);
      const staged = stagingName();
      const stage_fd = native.openChild!(dir_fd, staged, 1);
      const target_fd = native.openChild!(dir_fd, 'file.txt', 0);
      try {
        /* In-place rewrite keeps the same file index, so identity must be
         * changed by replacing the directory entry: move the old file away
         * (allowed with FILE_SHARE_DELETE) and create a new one. */
        fs.renameSync(path.join(root, 'file.txt'), path.join(root, 'file-old.txt'));
        fs.writeFileSync(path.join(root, 'file.txt'), 'externally rewritten');
        assert.throws(() => native.replaceChild!(dir_fd, staged, 'file.txt', stage_fd, target_fd),
          (error: NodeJS.ErrnoException) => error.code === 'SCOPED_FILE_CHANGED');
        assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'externally rewritten');
        native.removeStagedChild!(dir_fd, staged);
        assert.equal(fs.readdirSync(root).includes(staged), false);
      } finally {
        scopedIo.closeSync(stage_fd);
        scopedIo.closeSync(target_fd);
        scopedIo.closeSync(dir_fd);
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('round-trips a scoped staged save with metadata and conflict detection', async () => {
    const native = loadNative();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-preview-'));
    try {
      fs.writeFileSync(path.join(root, 'file.txt'), 'v1');
      const identity = fs.statSync(root, { bigint: true });
      const saved = await saveScopedVersionedFile({
        native, root, relative: 'file.txt', rootDevice: identity.dev, rootInode: identity.ino,
        expectedVersion: versionOf(root, 'file.txt', native), content: Buffer.from('v2'),
        scopeStillValid: async () => true,
      });
      assert.equal(saved.status, 'saved');
      assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'v2');
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.zerone-preview-')), false);
      /* Make the saved version stale with an external write, then save again. */
      fs.writeFileSync(path.join(root, 'file.txt'), 'externally changed');
      const stale = await saveScopedVersionedFile({
        native, root, relative: 'file.txt', rootDevice: identity.dev, rootInode: identity.ino,
        expectedVersion: saved.version, content: Buffer.from('v3'),
        scopeStillValid: async () => true,
      });
      assert.equal(stale.status, 'conflict');
      fs.linkSync(path.join(root, 'file.txt'), path.join(root, 'hard.txt'));
      await assert.rejects(() => saveScopedVersionedFile({
        native, root, relative: 'file.txt', rootDevice: identity.dev, rootInode: identity.ino,
        expectedVersion: versionOf(root, 'file.txt', native), content: Buffer.from('v4'),
        scopeStillValid: async () => true,
      }), /multiple hard links/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('Windows scoped preview reader', { skip: !isWindows }, () => {
  const sessionFor = (root: string): StoredSession => ({ id: 'win-reader-session', working_directory: root, workspace_directory: '' });
  const requestUrl = (absPath: string) =>
    `http://local/api/files/secure-preview?session=win-reader-session&path=${encodeURIComponent(absPath)}`;
  const readerFor = (session: StoredSession) =>
    new SessionPreviewReader(() => true, id => id === session.id ? session : undefined, loadNative());

  it('serves an authorized file and rejects paths outside the session root', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-reader-')));
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-reader-outside-')));
    try {
      fs.mkdirSync(path.join(root, 'dir'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dir', 'file.txt'), 'scoped');
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
      const session = sessionFor(root);
      const served = await readerFor(session).readVersioned('proof', requestUrl(path.join(root, 'dir', 'file.txt')));
      assert.equal(served.content.toString('utf8'), 'scoped');
      await assert.rejects(
        () => readerFor(session).readVersioned('proof', requestUrl(path.join(outside, 'secret.txt'))),
        /outside the session scope/i,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects sources above the preview cap', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-reader-')));
    try {
      fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(PREVIEW_SOURCE_MAX_BYTES + 1));
      await assert.rejects(
        () => readerFor(sessionFor(root)).readVersioned('proof', requestUrl(path.join(root, 'big.bin'))),
        error => error instanceof PreviewSourceLimitError,
      );
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('retries once when metadata changes during the first read', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-win-reader-')));
    try {
      fs.writeFileSync(path.join(root, 'file.txt'), 'stable');
      const identity = fs.statSync(root, { bigint: true });
      let mutated = false;
      const result = await readVersionedScopedPreviewFile(loadNative(), root, 'file.txt', identity.dev, identity.ino, {
        afterStat: async () => {
          if (mutated) return;
          mutated = true;
          /* Bump mtime without touching content: the first pass detects the
           * mismatch, and the single retry must succeed. */
          const when = new Date(Date.now() + 2_000);
          fs.utimesSync(path.join(root, 'file.txt'), when, when);
        },
      });
      assert.equal(mutated, true);
      assert.equal(result.content.toString('utf8'), 'stable');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
