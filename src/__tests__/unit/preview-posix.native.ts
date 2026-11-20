import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readScopedPreviewFile, readVersionedScopedPreviewFile } from '../../lib/preview-posix-read';
import { loadPreviewNativeBinding } from '../../lib/preview-native-loader';
import { FileAccessGrantRegistry } from '../../lib/file-access-grants';
import { SessionPreviewGrantService } from '../../lib/session-preview-grants';
import { SessionPreviewReader } from '../../lib/session-preview-reader';
import { createPreviewRequestProof, PreviewRequestProofVerifier } from '../../lib/preview-request-proof';
import { initializePreviewCredential } from '../../lib/preview-credential-vault';
import { closeDb, getDb } from '../../lib/db/connection';
import { GET as getSecurePreview } from '../../app/api/files/secure-preview/route';
import { GET as getSecureAttachment } from '../../app/api/files/secure-attachment/route';
import { POST as saveSecurePreview } from '../../app/api/files/secure-preview-save/route';
import { NextRequest } from 'next/server';
import { readFileVersion } from '../../lib/file-version';
import { saveVersionedFile } from '../../lib/file-version-save';
import { saveScopedVersionedFile } from '../../lib/scoped-version-save';
import { defaultMemoryWorkspaceResolver } from '@zerone-agent/agent-sdk';
import { workspaceProjectionPath } from '../../lib/memory/projection';

const isPosix = process.platform === 'darwin' || process.platform === 'linux';
const modulePath = process.env.PREVIEW_NATIVE_TEST_MODULE ?? path.resolve('native/build/Release/preview_scoped.node');
if (isPosix && !path.isAbsolute(modulePath)) throw new Error('PREVIEW_NATIVE_TEST_MODULE must be an absolute path');
/* Loaded lazily behind the platform guard: on win32 the whole suite skips and
 * the (win32-flavored) binding is never dereferenced. */
const native = (isPosix
  ? process.env.PREVIEW_NATIVE_TEST_MODULE
    ? createRequire(import.meta.url)(modulePath)
    : loadPreviewNativeBinding()
  : null) as ReturnType<typeof loadPreviewNativeBinding>;

describe('POSIX scoped preview file descriptor', { skip: !isPosix }, () => {
  it('serves an authenticated session file and rejects replay and paths outside its root', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-route-'));
    const originalDataDir = process.env.ZERONE_DATA_DIR;
    const originalMemoriesDir = process.env.ZERONE_MEMORIES_DIR;
    const root = path.join(parent, 'workspace');
    const token = 'b'.repeat(64);
    try {
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, 'file.txt'), 'trusted');
      fs.writeFileSync(path.join(root, 'binary.txt'), Buffer.from([0xff, 0]));
      fs.writeFileSync(path.join(root, 'bad.zip'), 'not a zip');
      fs.writeFileSync(path.join(root, 'source.ts'), 'const value = 1;');
      fs.writeFileSync(path.join(root, 'README.MD'), '# Heading');
      fs.writeFileSync(path.join(root, 'large.txt'), Buffer.alloc(10 * 1024 * 1024 + 1, 65));
      fs.writeFileSync(path.join(root, 'large.mp4'), Buffer.alloc(10 * 1024 * 1024 + 1));
      fs.writeFileSync(path.join(parent, 'outside.txt'), 'private');
      process.env.ZERONE_DATA_DIR = path.join(parent, 'data');
      process.env.ZERONE_MEMORIES_DIR = path.join(parent, 'memories');
      process.env.ZERONE_PREVIEW_REQUEST_CREDENTIAL = token;
      initializePreviewCredential();
      getDb().prepare('INSERT INTO chat_sessions (id, working_directory) VALUES (?, ?)').run('session-one', root);
      const makeRequest = (file: string) => {
        const url = `http://127.0.0.1:3190/api/files/secure-preview?session=session-one&path=${encodeURIComponent(file)}`;
        const proof = createPreviewRequestProof(token, 'GET', url);
        return new NextRequest(url, { headers: { 'x-zerone-preview-credential': proof } });
      };
      const valid = makeRequest(path.join(root, 'file.txt'));
      const response = await getSecurePreview(valid);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'trusted');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('x-file-editable'), '1');
      assert.equal((await getSecurePreview(makeRequest(path.join(root, 'binary.txt')))).headers.get('x-file-editable'), '0');
      assert.equal((await getSecurePreview(makeRequest(path.join(root, 'source.ts')))).headers.get('x-file-language'), 'typescript');
      const upperMarkdown = await getSecurePreview(makeRequest(path.join(root, 'README.MD')));
      assert.equal(upperMarkdown.headers.get('x-file-editable'), '1');
      assert.equal(upperMarkdown.headers.get('x-file-language'), 'markdown');
      assert.equal(response.headers.get('x-file-version'), (await readFileVersion(path.join(root, 'file.txt'))).version);
      assert.equal((await getSecurePreview(valid)).status, 403);
      assert.equal((await getSecurePreview(makeRequest(path.join(parent, 'outside.txt')))).status, 403);
      const workspaceId = (await defaultMemoryWorkspaceResolver(root)).id;
      const memoryPath = workspaceProjectionPath(workspaceId);
      const memoryRequest = makeRequest(memoryPath);
      const memory = await getSecurePreview(memoryRequest);
      assert.equal(memory.status, 200);
      assert.equal(memory.headers.get('x-file-editable'), '0');
      assert.match(await memory.text(), /^# Workspace Memory/);
      assert.equal((await getSecurePreview(memoryRequest)).status, 403);
      assert.equal((await getSecurePreview(makeRequest(workspaceProjectionPath('other')))).status, 403);
      const memoryEditUrl = `${makeRequest(memoryPath).url}&mode=edit`;
      assert.equal((await getSecurePreview(new NextRequest(memoryEditUrl, { headers: { 'x-zerone-preview-credential': createPreviewRequestProof(token, 'GET', memoryEditUrl) } }))).status, 403);
      assert.equal((await getSecurePreview(makeRequest(path.join(root, 'bad.zip')))).status, 422);
      const largeText = await getSecurePreview(makeRequest(path.join(root, 'large.txt')));
      assert.equal(largeText.status, 200);
      assert.equal(largeText.headers.get('x-preview-status'), 'too-large');
      assert.equal(largeText.headers.get('x-file-editable'), '1');
      const largeVideo = await getSecurePreview(makeRequest(path.join(root, 'large.mp4')));
      assert.equal(largeVideo.status, 200);
      assert.equal(largeVideo.headers.get('x-preview-status'), 'too-large');
      assert.equal(largeVideo.headers.get('x-file-editable'), '0');
      const editUrl = `${makeRequest(path.join(root, 'large.txt')).url}&mode=edit`;
      const editProof = createPreviewRequestProof(token, 'GET', editUrl);
      const editRequest = new NextRequest(editUrl, { headers: { 'x-zerone-preview-credential': editProof } });
      const editResponse = await getSecurePreview(editRequest);
      assert.equal(editResponse.status, 200);
      assert.equal((await editResponse.arrayBuffer()).byteLength, 10 * 1024 * 1024 + 1);
      assert.equal((await getSecurePreview(editRequest)).status, 403);
      const outsideEditUrl = `${makeRequest(path.join(parent, 'outside.txt')).url}&mode=edit`;
      assert.equal((await getSecurePreview(new NextRequest(outsideEditUrl, { headers: { 'x-zerone-preview-credential': createPreviewRequestProof(token, 'GET', outsideEditUrl) } }))).status, 403);
      const binaryEditUrl = `${makeRequest(path.join(root, 'binary.txt')).url}&mode=edit`;
      assert.equal((await getSecurePreview(new NextRequest(binaryEditUrl, { headers: { 'x-zerone-preview-credential': createPreviewRequestProof(token, 'GET', binaryEditUrl) } }))).status, 403);
      const videoEditUrl = `${makeRequest(path.join(root, 'large.mp4')).url}&mode=edit`;
      assert.equal((await getSecurePreview(new NextRequest(videoEditUrl, { headers: { 'x-zerone-preview-credential': createPreviewRequestProof(token, 'GET', videoEditUrl) } }))).status, 403);
      const unsignedEditUrl = `${makeRequest(path.join(root, 'large.txt')).url}&mode=edit`;
      const previewOnlyProof = createPreviewRequestProof(token, 'GET', makeRequest(path.join(root, 'large.txt')).url);
      assert.equal((await getSecurePreview(new NextRequest(unsignedEditUrl, { headers: { 'x-zerone-preview-credential': previewOnlyProof } }))).status, 403);
      const malformedModeUrl = `${makeRequest(path.join(root, 'file.txt')).url}&mode=edit&mode=edit`;
      assert.equal((await getSecurePreview(new NextRequest(malformedModeUrl, { headers: { 'x-zerone-preview-credential': createPreviewRequestProof(token, 'GET', malformedModeUrl) } }))).status, 403);
      assert.equal((await getSecurePreview(new NextRequest(valid.url))).status, 403);
      const attachmentUrl = `http://127.0.0.1:3190/api/files/secure-attachment?session=session-one&path=${encodeURIComponent(path.join(root, 'large.txt'))}`;
      const attachmentProof = createPreviewRequestProof(token, 'GET', attachmentUrl);
      const attachmentRequest = new NextRequest(attachmentUrl, { headers: { 'x-zerone-preview-credential': attachmentProof } });
      const attachment = await getSecureAttachment(attachmentRequest);
      assert.equal(attachment.status, 200);
      assert.equal(attachment.headers.get('content-type'), 'text/plain');
      assert.equal((await attachment.arrayBuffer()).byteLength, 10 * 1024 * 1024 + 1);
      assert.equal((await getSecureAttachment(attachmentRequest)).status, 403);
      assert.equal((await getSecureAttachment(new NextRequest(attachmentUrl))).status, 403);
      const cancelledAttachment = await getSecureAttachment(new NextRequest(attachmentUrl, { headers: { 'x-zerone-preview-credential': createPreviewRequestProof(token, 'GET', attachmentUrl) } }));
      assert.ok(cancelledAttachment.body);
      const attachmentReader = cancelledAttachment.body.getReader();
      assert.equal((await attachmentReader.read()).done, false);
      await attachmentReader.cancel();
      assert.equal((await attachmentReader.read()).done, true);
      const url = 'http://127.0.0.1:3190/api/files/secure-preview-save';
      const version = response.headers.get('x-file-version');
      const savedBody = JSON.stringify({ session: 'session-one', filePath: path.join(root, 'file.txt'), version, content: 'saved' });
      const makeSave = (body: string, signedBody = body) => {
        const digest = createHash('sha256').update(signedBody).digest('hex');
        const proof = createPreviewRequestProof(token, 'POST', url, Date.now(), digest);
        return new NextRequest(url, { method: 'POST', body, headers: { 'x-zerone-preview-credential': proof, 'x-zerone-preview-body-digest': digest } });
      };
      let cancelled = false;
      const oversized = new ReadableStream<Uint8Array>({
        pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
        cancel() { cancelled = true; },
      });
      const claimedDigest = 'a'.repeat(64);
      const oversizedRequest = new NextRequest(url, {
        method: 'POST', body: oversized, duplex: 'half', headers: {
          'x-zerone-preview-credential': createPreviewRequestProof(token, 'POST', url, Date.now(), claimedDigest),
          'x-zerone-preview-body-digest': claimedDigest,
        },
      } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: 'half' });
      assert.equal((await saveSecurePreview(oversizedRequest)).status, 413);
      assert.equal(cancelled, true);
      let invalidCancelled = false;
      const invalidBody = new ReadableStream<Uint8Array>({
        pull(controller) { controller.enqueue(Uint8Array.from([0xff])); },
        cancel() { invalidCancelled = true; },
      });
      const invalidRequest = new NextRequest(url, { method: 'POST', body: invalidBody, duplex: 'half', headers: {
        'x-zerone-preview-credential': createPreviewRequestProof(token, 'POST', url, Date.now(), claimedDigest),
        'x-zerone-preview-body-digest': claimedDigest,
      } } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: 'half' });
      assert.equal((await saveSecurePreview(invalidRequest)).status, 403);
      assert.equal(invalidCancelled, true);
      assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'trusted');
      const largeContent = 'B'.repeat(10 * 1024 * 1024 + 1);
      const largeBody = JSON.stringify({ session: 'session-one', filePath: path.join(root, 'large.txt'), version: editResponse.headers.get('x-file-version'), content: largeContent });
      assert.equal((await saveSecurePreview(makeSave(largeBody))).status, 200);
      assert.equal(fs.readFileSync(path.join(root, 'large.txt'), 'utf8'), largeContent);
      assert.equal((await saveSecurePreview(makeSave(largeBody))).status, 409);
      assert.equal((await saveSecurePreview(makeSave(savedBody + ' ', savedBody))).status, 403);
      assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'trusted');
      const save = makeSave(savedBody);
      assert.equal((await saveSecurePreview(save)).status, 200);
      assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'saved');
      const splitBody = Buffer.from(JSON.stringify({ session: 'session-one', filePath: path.join(root, 'file.txt'), version: (await readFileVersion(path.join(root, 'file.txt'))).version, content: '😀' }));
      const splitIndex = splitBody.indexOf(Buffer.from('😀')) + 1;
      const splitDigest = createHash('sha256').update(splitBody).digest('hex');
      const splitStream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(splitBody.subarray(0, splitIndex)); controller.enqueue(splitBody.subarray(splitIndex)); controller.close(); } });
      const splitRequest = new NextRequest(url, { method: 'POST', body: splitStream, duplex: 'half', headers: {
        'x-zerone-preview-credential': createPreviewRequestProof(token, 'POST', url, Date.now(), splitDigest), 'x-zerone-preview-body-digest': splitDigest,
      } } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: 'half' });
      assert.equal((await saveSecurePreview(splitRequest)).status, 200);
      assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), '😀');
      const streamVersion = (await readFileVersion(path.join(root, 'file.txt'))).version;
      const streamUrl = `${url}?${new URLSearchParams({ stream: '1', session: 'session-one', path: path.join(root, 'file.txt'), version: streamVersion })}`;
      const streamChunk = new Uint8Array(1024 * 1024).fill(67);
      const streamHash = createHash('sha256');
      for (let i = 0; i < 65; i++) streamHash.update(streamChunk);
      const streamDigest = streamHash.digest('hex');
      let chunkIndex = 0;
      const uploadStream = new ReadableStream<Uint8Array>({ pull(controller) {
        if (chunkIndex++ === 65) controller.close(); else controller.enqueue(streamChunk);
      } });
      const streamRequest = new NextRequest(streamUrl, { method: 'POST', body: uploadStream, duplex: 'half', headers: {
        'x-zerone-preview-credential': createPreviewRequestProof(token, 'POST', streamUrl, Date.now(), streamDigest), 'x-zerone-preview-body-digest': streamDigest,
      } } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: 'half' });
      assert.equal((await saveSecurePreview(streamRequest)).status, 200);
      assert.equal(fs.statSync(path.join(root, 'file.txt')).size, 65 * 1024 * 1024);
      const retryBytes = Buffer.from('retry');
      const retryDigest = createHash('sha256').update(retryBytes).digest('hex');
      const retry = new NextRequest(streamUrl, { method: 'POST', body: retryBytes, headers: {
        'x-zerone-preview-credential': createPreviewRequestProof(token, 'POST', streamUrl, Date.now(), retryDigest), 'x-zerone-preview-body-digest': retryDigest,
      } });
      assert.equal((await saveSecurePreview(retry)).status, 409);
      assert.equal(fs.statSync(path.join(root, 'file.txt')).size, 65 * 1024 * 1024);
      const alteredUrl = `${url}?${new URLSearchParams({ stream: '1', session: 'session-one', path: path.join(root, 'file.txt'), version: (await readFileVersion(path.join(root, 'file.txt'))).version })}`;
      const altered = new NextRequest(alteredUrl, { method: 'POST', body: 'altered', headers: {
        'x-zerone-preview-credential': createPreviewRequestProof(token, 'POST', alteredUrl, Date.now(), retryDigest), 'x-zerone-preview-body-digest': retryDigest,
      } });
      assert.equal((await saveSecurePreview(altered)).status, 403);
      assert.equal(fs.statSync(path.join(root, 'file.txt')).size, 65 * 1024 * 1024);
      let outsideCancelled = false;
      const outsideStream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(retryBytes); }, cancel() { outsideCancelled = true; } });
      const outsideStreamUrl = `${url}?${new URLSearchParams({ stream: '1', session: 'session-one', path: path.join(parent, 'outside.txt'), version: streamVersion })}`;
      const outsideStreamRequest = new NextRequest(outsideStreamUrl, { method: 'POST', body: outsideStream, duplex: 'half', headers: {
        'x-zerone-preview-credential': createPreviewRequestProof(token, 'POST', outsideStreamUrl, Date.now(), retryDigest), 'x-zerone-preview-body-digest': retryDigest,
      } } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: 'half' });
      assert.equal((await saveSecurePreview(outsideStreamRequest)).status, 403);
      assert.equal(outsideCancelled, true);
      assert.equal(fs.readFileSync(path.join(parent, 'outside.txt'), 'utf8'), 'private');
      // A consumed Fetch Request cannot be read twice; recreate it with the same proof.
      const replay = new NextRequest(url, { method: 'POST', body: savedBody, headers: { 'x-zerone-preview-credential': save.headers.get('x-zerone-preview-credential')!, 'x-zerone-preview-body-digest': save.headers.get('x-zerone-preview-body-digest')! } });
      assert.equal((await saveSecurePreview(replay)).status, 403);
      assert.equal((await saveSecurePreview(makeSave(savedBody))).status, 409);
      fs.unlinkSync(path.join(root, 'file.txt'));
      const deleted = await saveSecurePreview(makeSave(savedBody));
      assert.equal(deleted.status, 409);
      assert.deepEqual(await deleted.json(), { status: 'conflict', currentVersion: null });
      const outsideBody = JSON.stringify({ session: 'session-one', filePath: path.join(parent, 'missing.txt'), version, content: 'saved' });
      assert.equal((await saveSecurePreview(makeSave(outsideBody))).status, 403);
    } finally {
      closeDb();
      if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR; else process.env.ZERONE_DATA_DIR = originalDataDir;
      if (originalMemoriesDir === undefined) delete process.env.ZERONE_MEMORIES_DIR; else process.env.ZERONE_MEMORIES_DIR = originalMemoriesDir;
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('opens regular files but refuses traversal, symlinks and changed root identity', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-posix-'));
    const root = path.join(parent, 'root');
    try {
      fs.mkdirSync(root);
      fs.mkdirSync(path.join(root, 'dir'));
      fs.writeFileSync(path.join(root, 'dir', 'safe.txt'), 'safe');
      fs.writeFileSync(path.join(parent, 'secret'), 'outside');
      fs.symlinkSync(parent, path.join(root, 'escape'));
      fs.symlinkSync(path.join(root, 'dir', 'safe.txt'), path.join(root, 'link'));
      const stat = fs.statSync(root, { bigint: true });
      const fd = native.openScoped(root, 'dir/safe.txt', stat.dev, stat.ino);
      try { assert.equal(fs.readFileSync(fd, 'utf8'), 'safe'); } finally { fs.closeSync(fd); }
      for (const relative of ['../secret', 'escape/secret', 'link', 'dir//safe.txt', 'dir', '/etc/passwd', 'dir/']) {
        assert.throws(() => native.openScoped(root, relative, stat.dev, stat.ino), relative);
      }
      assert.throws(() => native.openScoped(root, 'dir/safe.txt', stat.dev, stat.ino + BigInt(1)));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('opens a writable handle without following symlinks or accepting changed roots', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-write-open-'));
    const root = path.join(parent, 'root');
    try {
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, 'file'), 'original');
      fs.writeFileSync(path.join(parent, 'outside'), 'private');
      fs.symlinkSync(path.join(parent, 'outside'), path.join(root, 'link'));
      const stat = fs.statSync(root, { bigint: true });
      assert.ok(native.openScopedWrite);
      const fd = native.openScopedWrite(root, 'file', stat.dev, stat.ino);
      try { fs.writeSync(fd, 'X', 0, 'utf8'); } finally { fs.closeSync(fd); }
      assert.equal(fs.readFileSync(path.join(root, 'file'), 'utf8'), 'Xriginal');
      assert.throws(() => native.openScopedWrite!(root, 'link', stat.dev, stat.ino));
      assert.throws(() => native.openScopedWrite!(root, 'file', stat.dev, stat.ino + BigInt(1)));
      assert.equal(fs.readFileSync(path.join(parent, 'outside'), 'utf8'), 'private');
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('copies metadata using open file handles without replacing destination bytes', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-metadata-'));
    const source = path.join(parent, 'source');
    const destination = path.join(parent, 'destination');
    try {
      fs.writeFileSync(source, 'source', { mode: 0o640 });
      fs.writeFileSync(destination, 'staged', { mode: 0o600 });
      if (process.platform === 'darwin') assert.equal(spawnSync('xattr', ['-w', 'user.zerone-preview-test', 'value', source]).status, 0);
      const src = fs.openSync(source, 'r');
      const dst = fs.openSync(destination, 'r+');
      try { assert.ok(native.copyMetadata); native.copyMetadata(src, dst); } finally { fs.closeSync(src); fs.closeSync(dst); }
      assert.equal(fs.readFileSync(destination, 'utf8'), 'staged');
      assert.equal(fs.statSync(destination).mode & 0o777, fs.statSync(source).mode & 0o777);
      if (process.platform === 'darwin') {
        const attribute = spawnSync('xattr', ['-p', 'user.zerone-preview-test', destination], { encoding: 'utf8' });
        assert.equal(attribute.status, 0);
        assert.equal(attribute.stdout.trim(), 'value');
      }
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('stages and replaces through the opened directory even if its path is swapped', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-stage-swap-'));
    const root = path.join(parent, 'root');
    const outside = path.join(parent, 'outside');
    const moved = path.join(root, 'moved');
    const staging = `.zerone-preview-${'a'.repeat(32)}`;
    try {
      fs.mkdirSync(root); fs.mkdirSync(path.join(root, 'dir')); fs.mkdirSync(outside);
      fs.writeFileSync(path.join(root, 'dir', 'target'), 'old');
      fs.writeFileSync(path.join(outside, 'target'), 'outside');
      const stat = fs.statSync(root, { bigint: true });
      assert.ok(native.openScopedDirectory && native.openChild && native.replaceChild && native.removeStagedChild);
      const directory = native.openScopedDirectory(root, 'dir', stat.dev, stat.ino);
      try {
        fs.renameSync(path.join(root, 'dir'), moved);
        fs.symlinkSync(outside, path.join(root, 'dir'));
        const staged = native.openChild(directory, staging, 1);
        const target = native.openChild(directory, 'target', 0);
        try {
          fs.writeFileSync(staged, 'new');
          assert.throws(() => native.openChild!(directory, '../outside', 0));
          assert.throws(() => native.removeStagedChild!(directory, 'target'));
          native.replaceChild(directory, staging, 'target', staged, target);
        } finally { fs.closeSync(staged); fs.closeSync(target); }
        assert.equal(fs.readFileSync(path.join(moved, 'target'), 'utf8'), 'new');
        assert.equal(fs.readFileSync(path.join(outside, 'target'), 'utf8'), 'outside');
        assert.throws(() => native.openScopedDirectory!(root, 'dir', stat.dev, stat.ino));
      } finally { fs.closeSync(directory); }
    } finally { fs.rmSync(parent, { recursive: true, force: true }); }
  });
  it('preserves macOS extended attributes through a staged save', { skip: process.platform !== 'darwin' }, async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-save-metadata-'));
    const file = path.join(parent, 'file');
    try {
      fs.writeFileSync(file, 'original', { mode: 0o640 });
      assert.equal(spawnSync('xattr', ['-w', 'user.zerone-preview-test', 'value', file]).status, 0);
      assert.ok(native.copyMetadata);
      const result = await saveVersionedFile(file, 'saved', (await readFileVersion(file)).version, { copyMetadata: native.copyMetadata });
      assert.equal(result.status, 'saved');
      assert.equal(fs.readFileSync(file, 'utf8'), 'saved');
      assert.equal(fs.statSync(file).mode & 0o777, 0o640);
      const attribute = spawnSync('xattr', ['-p', 'user.zerone-preview-test', file], { encoding: 'utf8' });
      assert.equal(attribute.status, 0);
      assert.equal(attribute.stdout.trim(), 'value');
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('checks versions and preserves metadata in scoped staged saves', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-scoped-save-'));
    const file = path.join(root, 'file');
    try {
      fs.writeFileSync(file, 'original', { mode: 0o640 });
      if (process.platform === 'darwin') assert.equal(spawnSync('xattr', ['-w', 'user.zerone-preview-test', 'value', file]).status, 0);
      const stat = fs.statSync(root, { bigint: true });
      const version = (await readFileVersion(file)).version;
      const params = { native, root, relative: 'file', rootDevice: stat.dev, rootInode: stat.ino, expectedVersion: version, content: Buffer.from('saved'), scopeStillValid: async () => true };
      const result = await saveScopedVersionedFile(params);
      assert.equal(result.status, 'saved');
      assert.equal(fs.readFileSync(file, 'utf8'), 'saved');
      assert.equal(fs.statSync(file).mode & 0o777, 0o640);
      if (process.platform === 'darwin') assert.equal(spawnSync('xattr', ['-p', 'user.zerone-preview-test', file], { encoding: 'utf8' }).stdout.trim(), 'value');
      assert.equal((await saveScopedVersionedFile(params)).status, 'conflict');
      const fresh = (await readFileVersion(file)).version;
      fs.linkSync(file, path.join(root, 'link'));
      await assert.rejects(saveScopedVersionedFile({ ...params, expectedVersion: fresh }), /hard links/i);
      assert.equal(fs.readFileSync(file, 'utf8'), 'saved');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('stages file-backed save content without buffering the complete upload', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-file-backed-save-'));
    const file = path.join(root, 'file');
    const upload = path.join(root, 'upload');
    try {
      fs.writeFileSync(file, 'original');
      const content = Buffer.alloc(2 * 1024 * 1024 + 17, 0x61);
      fs.writeFileSync(upload, content);
      const rootStat = fs.statSync(root, { bigint: true });
      const expectedVersion = (await readFileVersion(file)).version;
      const fd = fs.openSync(upload, 'r');
      try {
        const result = await saveScopedVersionedFile({ native, root, relative: 'file', rootDevice: rootStat.dev, rootInode: rootStat.ino,
          expectedVersion, content: { fd, size: content.length }, scopeStillValid: async () => true });
        assert.equal(result.status, 'saved');
        assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), createHash('sha256').update(content).digest('hex'));
      } finally { fs.closeSync(fd); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('rejects an incomplete file-backed upload without replacing the target or leaving a staged file', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-incomplete-upload-'));
    const file = path.join(root, 'file');
    const upload = path.join(root, 'upload');
    try {
      fs.writeFileSync(file, 'original');
      fs.writeFileSync(upload, 'partial');
      const stat = fs.statSync(root, { bigint: true });
      const fd = fs.openSync(upload, 'r');
      try {
        await assert.rejects(saveScopedVersionedFile({ native, root, relative: 'file', rootDevice: stat.dev, rootInode: stat.ino,
          expectedVersion: (await readFileVersion(file)).version, content: { fd, size: 100 }, scopeStillValid: async () => true }), /upload/i);
        assert.equal(fs.readFileSync(file, 'utf8'), 'original');
        assert.deepEqual(fs.readdirSync(root).sort(), ['file', 'upload']);
      } finally { fs.closeSync(fd); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('reports a conflict when an external edit grows beyond the preview limit', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-large-conflict-'));
    const file = path.join(root, 'file');
    try {
      fs.writeFileSync(file, 'original');
      const stat = fs.statSync(root, { bigint: true });
      const version = (await readFileVersion(file)).version;
      fs.writeFileSync(file, Buffer.alloc(10 * 1024 * 1024 + 1, 65));
      const changedVersion = (await readFileVersion(file)).version;
      const result = await saveScopedVersionedFile({
        native, root, relative: 'file', rootDevice: stat.dev, rootInode: stat.ino,
        expectedVersion: version, content: Buffer.from('draft'), scopeStillValid: async () => true,
      });
      assert.deepEqual(result, { status: 'conflict', currentVersion: changedVersion });
      assert.equal(fs.statSync(file).size, 10 * 1024 * 1024 + 1);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('rejects a force read when the file grows after stat', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-growing-read-'));
    const file = path.join(root, 'file');
    try {
      fs.writeFileSync(file, 'original');
      const stat = fs.statSync(root, { bigint: true });
      await assert.rejects(readVersionedScopedPreviewFile(native, root, 'file', stat.dev, stat.ino, {
        allowLarge: true, afterStat: async () => { fs.appendFileSync(file, ' appended'); },
      }), /changed while reading/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'original appended appended');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('rejects reads when a file is truncated or modified without changing length', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-mutating-read-'));
    const file = path.join(root, 'file');
    try {
      const stat = fs.statSync(root, { bigint: true });
      fs.writeFileSync(file, 'original');
      await assert.rejects(readVersionedScopedPreviewFile(native, root, 'file', stat.dev, stat.ino, {
        afterStat: async () => { fs.writeFileSync(file, 'new'); },
      }), /changed while reading/);
      fs.writeFileSync(file, 'original');
      await assert.rejects(readVersionedScopedPreviewFile(native, root, 'file', stat.dev, stat.ino, {
        afterStat: async () => { fs.writeFileSync(file, 'modified'); },
      }), /changed while reading/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('retries once when metadata changes during the first read', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-retry-once-'));
    const file = path.join(root, 'file');
    try {
      fs.writeFileSync(file, 'unchanged');
      const stat = fs.statSync(root, { bigint: true });
      let attempts = 0;
      const result = await readVersionedScopedPreviewFile(native, root, 'file', stat.dev, stat.ino, {
        afterStat: async () => {
          attempts++;
          if (attempts === 1) fs.chmodSync(file, 0o600);
        },
      });
      assert.equal(result.content.toString(), 'unchanged');
      assert.equal(attempts, 2);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('does not keep retrying when the file keeps changing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-retry-bounded-'));
    const file = path.join(root, 'file');
    try {
      fs.writeFileSync(file, 'unchanged');
      const stat = fs.statSync(root, { bigint: true });
      let attempts = 0;
      await assert.rejects(readVersionedScopedPreviewFile(native, root, 'file', stat.dev, stat.ino, {
        afterStat: async () => { attempts++; fs.appendFileSync(file, 'x'); },
      }), /changed while reading/);
      assert.equal(attempts, 2);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('does not retry unrelated read errors', async () => {
    let attempts = 0;
    const denied = {
      openScoped() { attempts++; throw new Error('access denied'); },
    };
    await assert.rejects(readVersionedScopedPreviewFile(denied, '/unused', 'file', BigInt(1), BigInt(1)), /access denied/);
    assert.equal(attempts, 1);
  });
  it('reports conflict and cleans staged data if the file changes during version hashing', async () => {
    for (const phase of ['initial', 'final'] as const) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-hash-race-'));
      const file = path.join(root, 'file');
      try {
        fs.writeFileSync(file, 'original');
        const stat = fs.statSync(root, { bigint: true });
        const version = (await readFileVersion(file)).version;
        const result = await saveScopedVersionedFile({ native, root, relative: 'file', rootDevice: stat.dev, rootInode: stat.ino,
          expectedVersion: version, content: Buffer.from('draft'), scopeStillValid: async () => true,
          afterVersionStat: current => { if (current === phase) fs.appendFileSync(file, ' external'); },
        });
        assert.deepEqual(result, { status: 'conflict', currentVersion: null });
        assert.equal(fs.readFileSync(file, 'utf8'), 'original external');
        assert.equal(fs.readdirSync(root).some(name => name.startsWith('.zerone-preview-')), false);
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
  });
  it('documents the accepted in-place external write race after final comparison', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-in-place-race-'));
    const file = path.join(root, 'file');
    try {
      fs.writeFileSync(file, 'original');
      const stat = fs.statSync(root, { bigint: true });
      const inode = fs.statSync(file).ino;
      const version = (await readFileVersion(file)).version;
      const result = await saveScopedVersionedFile({
        native, root, relative: 'file', rootDevice: stat.dev, rootInode: stat.ino,
        expectedVersion: version, content: Buffer.from('draft'), scopeStillValid: async () => true,
        afterFinalComparison: async () => {
          fs.writeFileSync(file, 'external change');
          assert.equal(fs.statSync(file).ino, inode);
        },
      });
      assert.equal(result.status, 'saved');
      assert.equal(fs.readFileSync(file, 'utf8'), 'draft');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('rejects a staged file replaced by a symlink before commit', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-scoped-swap-'));
    const file = path.join(root, 'file');
    const outside = path.join(root, 'outside');
    try {
      fs.writeFileSync(file, 'original'); fs.writeFileSync(outside, 'outside');
      const stat = fs.statSync(root, { bigint: true });
      const version = (await readFileVersion(file)).version;
      const result = await saveScopedVersionedFile({
        native, root, relative: 'file', rootDevice: stat.dev, rootInode: stat.ino,
        expectedVersion: version, content: Buffer.from('draft'), scopeStillValid: async () => true,
        afterFinalComparison: async () => {
          const stage = fs.readdirSync(root).find(name => name.startsWith('.zerone-preview-'));
          assert.ok(stage);
          fs.unlinkSync(path.join(root, stage));
          fs.symlinkSync(outside, path.join(root, stage));
        },
      });
      assert.equal(result.status, 'conflict');
      assert.equal(fs.readFileSync(file, 'utf8'), 'original');
      assert.equal(fs.readFileSync(outside, 'utf8'), 'outside');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('serializes scoped saves and rejects a revoked scope or replaced target', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-scoped-race-'));
    const file = path.join(root, 'file');
    try {
      fs.writeFileSync(file, 'original');
      const stat = fs.statSync(root, { bigint: true });
      const version = (await readFileVersion(file)).version;
      const params = { native, root, relative: 'file', rootDevice: stat.dev, rootInode: stat.ino, expectedVersion: version, content: Buffer.from('saved'), scopeStillValid: async () => true };
      const results = await Promise.all([saveScopedVersionedFile(params), saveScopedVersionedFile(params)]);
      assert.deepEqual(results.map(result => result.status).sort(), ['conflict', 'saved']);
      const current = (await readFileVersion(file)).version;
      let checks = 0;
      await assert.rejects(saveScopedVersionedFile({ ...params, expectedVersion: current, scopeStillValid: async () => ++checks === 1 }), /scope/i);
      let finalChecks = 0;
      await assert.rejects(saveScopedVersionedFile({ ...params, expectedVersion: current, scopeStillValid: async () => ++finalChecks < 3 }), /scope/i);
      assert.equal(fs.readFileSync(file, 'utf8'), 'saved');
      assert.equal(fs.readdirSync(root).some(name => name.startsWith('.zerone-preview-')), false);
      const replaced = await saveScopedVersionedFile({
        ...params, expectedVersion: current,
        afterFinalComparison: async () => { fs.renameSync(file, path.join(root, 'old')); fs.writeFileSync(file, 'replacement'); },
      });
      assert.equal(replaced.status, 'conflict');
      assert.equal(fs.readFileSync(file, 'utf8'), 'replacement');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('reads through the descriptor and rejects sources above the preview cap', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-posix-size-'));
    try {
      const stat = fs.statSync(parent, { bigint: true });
      fs.writeFileSync(path.join(parent, 'small'), 'hello');
      fs.writeFileSync(path.join(parent, 'large'), Buffer.alloc(10 * 1024 * 1024 + 1));
      let openedFd = -1;
      const tracked = { openScoped: (...args: Parameters<typeof native.openScoped>) => { openedFd = native.openScoped(...args); return openedFd; } };
      assert.equal((await readScopedPreviewFile(tracked, parent, 'small', stat.dev, stat.ino)).toString(), 'hello');
      assert.throws(() => fs.fstatSync(openedFd), { code: 'EBADF' });
      await assert.rejects(readScopedPreviewFile(tracked, parent, 'large', stat.dev, stat.ino), /limit|size/i);
      const forced = await readVersionedScopedPreviewFile(tracked, parent, 'large', stat.dev, stat.ino, { allowLarge: true });
      assert.equal(forced.content.length, 10 * 1024 * 1024 + 1);
      assert.equal(forced.version, (await readFileVersion(path.join(parent, 'large'))).version);
      assert.throws(() => fs.fstatSync(openedFd), { code: 'EBADF' });
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('keeps reading the opened file after its root path is replaced', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-posix-swap-'));
    const root = path.join(parent, 'root');
    const moved = path.join(parent, 'moved');
    const outside = path.join(parent, 'outside');
    try {
      fs.mkdirSync(root);
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(root, 'file'), 'trusted');
      fs.writeFileSync(path.join(outside, 'file'), 'outside');
      const stat = fs.statSync(root, { bigint: true });
      const fd = native.openScoped(root, 'file', stat.dev, stat.ino);
      try {
        fs.renameSync(root, moved);
        fs.symlinkSync(outside, root);
        assert.equal(fs.readFileSync(fd, 'utf8'), 'trusted');
      } finally { fs.closeSync(fd); }
      assert.throws(() => native.openScoped(root, 'file', stat.dev, stat.ino));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('uses the session grant root identity when opening the file', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-posix-grant-'));
    const root = path.join(parent, 'root');
    try {
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, 'file'), 'trusted');
      const session = { id: 'session', working_directory: root, workspace_directory: '' };
      const service = new SessionPreviewGrantService(new FileAccessGrantRegistry(), id => id === session.id ? session : undefined);
      const token = await service.issue(session.id, path.join(root, 'file'));
      const grant = await service.resolve(token, session.id);
      assert.ok(grant?.rootIdentity);
      const { device, inode } = grant.rootIdentity;
      assert.equal((await readScopedPreviewFile(native, grant.root, 'file', device, inode)).toString(), 'trusted');
      fs.renameSync(root, path.join(parent, 'old'));
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, 'file'), 'replacement');
      assert.equal(await service.resolve(token, session.id), undefined);
      await assert.rejects(readScopedPreviewFile(native, grant.root, 'file', device, inode));
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('requires request authentication before resolving and reading a session file', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-reader-'));
    const root = path.join(parent, 'root');
    try {
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, 'file'), 'trusted');
      fs.writeFileSync(path.join(parent, 'secret'), 'outside');
      fs.writeFileSync(path.join(root, 'bad.zip'), 'not a zip');
      const session = { id: 'session', working_directory: root, workspace_directory: '' };
      const urlFor = (id: string, file: string) => `http://127.0.0.1:3000/api/files/secure-preview?${new URLSearchParams({ session: id, path: file })}`;
      let lookedUp = false;
      const reader = new SessionPreviewReader(
        proof => proof === 'valid',
        id => { lookedUp = true; return id === session.id ? session : undefined; },
        native,
      );
      await assert.rejects(reader.read('bad', urlFor(session.id, path.join(root, 'file'))), /auth/i);
      assert.equal(lookedUp, false);
      assert.equal((await reader.read('valid', urlFor(session.id, path.join(root, 'file')))).toString(), 'trusted');
      await assert.rejects(reader.read('valid', urlFor(session.id, path.join(parent, 'secret'))), /scope/i);
      await assert.rejects(reader.read('valid', urlFor('other', path.join(root, 'file'))), /session/i);
      await assert.rejects(reader.read('valid', urlFor(session.id, path.join(root, 'bad.zip'))), /unsupported or unsafe/i);
      await assert.rejects(reader.read('valid', `${urlFor(session.id, path.join(root, 'file'))}&path=other`), /parameter/i);
      let revoked = false;
      const revokingReader = new SessionPreviewReader(
        () => true,
        id => !revoked && id === session.id ? session : undefined,
        { openScoped: (...args) => { const fd = native.openScoped(...args); revoked = true; return fd; } },
      );
      await assert.rejects(revokingReader.read('valid', urlFor(session.id, path.join(root, 'file'))), /scope/i);
      revoked = false;
      await assert.rejects(revokingReader.read('valid', urlFor(session.id, path.join(root, 'bad.zip'))), /scope/i);
      const secret = 'a'.repeat(64);
      const verifier = new PreviewRequestProofVerifier(secret);
      const signedReader = new SessionPreviewReader(
        (proof, method, url) => verifier.consume(proof, method, url),
        id => id === session.id ? session : undefined,
        native,
      );
      const url = urlFor(session.id, path.join(root, 'file'));
      const proof = createPreviewRequestProof(secret, 'GET', url);
      await assert.rejects(signedReader.read(proof, urlFor(session.id, path.join(parent, 'secret'))), /auth/i);
      assert.equal((await signedReader.read(proof, url)).toString(), 'trusted');
      await assert.rejects(signedReader.read(proof, url), /auth/i);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
});
