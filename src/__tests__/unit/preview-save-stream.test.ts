import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { readSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PreviewSaveBusyError, withPreviewSaveStream } from '../../lib/preview-save-stream';

test('streams a large authenticated text upload through a private temporary file', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'preview-save-stream-test-'));
  const chunk = new Uint8Array(1024 * 1024).fill(65);
  const hash = createHash('sha256');
  for (let i = 0; i < 65; i++) hash.update(chunk);
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) {
    if (index++ === 65) controller.close(); else controller.enqueue(chunk);
  } });
  try {
    const size = await withPreviewSaveStream(stream, hash.digest('hex'), async upload => {
      const bytes = Buffer.alloc(1);
      assert.equal(readSync(upload.fd, bytes, 0, 1, upload.size - 1), 1);
      assert.equal(bytes[0], 65);
      return upload.size;
    }, root);
    assert.equal(size, 65 * 1024 * 1024);
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects an altered upload and cleans its staged file', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'preview-save-stream-test-'));
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('different')); controller.close(); } });
  try {
    await assert.rejects(withPreviewSaveStream(stream, '0'.repeat(64), async () => { throw new Error('must not commit'); }, root), /digest/);
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('preserves UTF-8 characters split across bounded internal chunks', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'preview-save-stream-test-'));
  const bytes = new TextEncoder().encode(`${'a'.repeat(65535)}😀`);
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });
  try {
    await withPreviewSaveStream(stream, createHash('sha256').update(bytes).digest('hex'), async upload => {
      const ending = Buffer.alloc(4);
      assert.equal(readSync(upload.fd, ending, 0, ending.length, upload.size - ending.length), 4);
      assert.equal(ending.toString('utf8'), '😀');
    }, root);
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects binary and invalid UTF-8 uploads before committing', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'preview-save-stream-test-'));
  try {
    for (const bytes of [Uint8Array.of(65, 0, 66), Uint8Array.of(0xff)]) {
      const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });
      const digest = createHash('sha256').update(bytes).digest('hex');
      await assert.rejects(withPreviewSaveStream(stream, digest, async () => { throw new Error('must not commit'); }, root));
      assert.deepEqual(await readdir(root), []);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('cancels a stalled upload and removes its private temporary file', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'preview-save-stream-test-'));
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  try {
    await assert.rejects(withPreviewSaveStream(stream, '0'.repeat(64), async () => undefined, root, 20), /timed out/);
    assert.equal(cancelled, true);
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('bounds concurrent temporary uploads and releases capacity after completion', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'preview-save-stream-test-'));
  let release!: () => void;
  let allStarted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { allStarted = resolve; });
  let count = 0;
  const empty = () => new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } });
  const digest = createHash('sha256').digest('hex');
  const saves = Array.from({ length: 4 }, () => withPreviewSaveStream(empty(), digest, async () => {
    if (++count === 4) allStarted();
    await gate;
  }, root));
  try {
    await started;
    await assert.rejects(withPreviewSaveStream(empty(), digest, async () => undefined, root), PreviewSaveBusyError);
    release();
    await Promise.all(saves);
    await withPreviewSaveStream(empty(), digest, async () => undefined, root);
    assert.deepEqual(await readdir(root), []);
  } finally {
    release();
    await Promise.allSettled(saves);
    await rm(root, { recursive: true, force: true });
  }
});
