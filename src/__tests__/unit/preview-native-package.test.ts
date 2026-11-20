import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { copyPreviewNativeBinding } from '../../../scripts/copy-preview-native-binding.mjs';

describe('preview native packaging', () => {
  it('copies only the production binding to the standalone runtime', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'preview-package-'));
    try {
      const source = path.join(root, 'native/build/Release');
      const output = path.join(root, 'standalone');
      await mkdir(source, { recursive: true });
      await writeFile(path.join(source, 'preview_scoped.node'), 'production');
      await writeFile(path.join(source, 'preview_scoped_race.node'), 'test hook');
      assert.equal(copyPreviewNativeBinding(root, output, 'darwin'), true);
      assert.equal(await readFile(path.join(output, 'native/build/Release/preview_scoped.node'), 'utf8'), 'production');
      await assert.rejects(readFile(path.join(output, 'native/build/Release/preview_scoped_race.node')));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails closed when a supported platform lacks its production binding', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'preview-package-'));
    try {
      assert.throws(() => copyPreviewNativeBinding(root, path.join(root, 'standalone'), 'linux'), /binding/i);
      assert.throws(() => copyPreviewNativeBinding(root, path.join(root, 'standalone'), 'win32'), /binding/i);
      assert.equal(copyPreviewNativeBinding(root, path.join(root, 'standalone'), 'freebsd'), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('resolves the native build plan per platform', async () => {
    const { resolvePreviewBuildPlan } = await import('../../../scripts/build-preview-native.mjs');
    assert.deepEqual(resolvePreviewBuildPlan('freebsd', { NEXT_PUBLIC_UNIFIED_PREVIEW: '1' }), { supported: false, enabled: true });
    assert.deepEqual(resolvePreviewBuildPlan('win32', {}), { supported: true, enabled: true });
    assert.deepEqual(resolvePreviewBuildPlan('win32', { NEXT_PUBLIC_UNIFIED_PREVIEW: '0' }), { supported: true, enabled: false });
    assert.deepEqual(resolvePreviewBuildPlan('darwin', {}), { supported: true, enabled: true });
    assert.deepEqual(resolvePreviewBuildPlan('linux', {}), { supported: true, enabled: false });
  });

  it('includes public assets and static chunks in standalone output', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'preview-package-assets-'));
    try {
      await mkdir(path.join(root, 'public/vendor/pdfjs'), { recursive: true });
      await mkdir(path.join(root, '.next/static/chunks'), { recursive: true });
      await mkdir(path.join(root, 'native/build/Release'), { recursive: true });
      await writeFile(path.join(root, 'public/vendor/pdfjs/pdf.worker.min.mjs'), 'worker');
      await writeFile(path.join(root, '.next/static/chunks/app.js'), 'chunk');
      await writeFile(path.join(root, 'native/build/Release/preview_scoped.node'), 'binding');
      const result = spawnSync(process.execPath, [path.resolve('scripts/prepare-preview-standalone.mjs')], {
        cwd: root, env: { ...process.env, NEXT_PUBLIC_UNIFIED_PREVIEW: '1' }, encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(await readFile(path.join(root, '.next/standalone/public/vendor/pdfjs/pdf.worker.min.mjs'), 'utf8'), 'worker');
      assert.equal(await readFile(path.join(root, '.next/standalone/.next/static/chunks/app.js'), 'utf8'), 'chunk');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
