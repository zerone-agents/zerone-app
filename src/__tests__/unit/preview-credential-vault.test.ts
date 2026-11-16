import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb } from '../../lib/db/connection';
import { initializePreviewCredential, consumePreviewRequestProof } from '../../lib/preview-credential-vault';
import { createPreviewRequestProof } from '../../lib/preview-request-proof';

describe('preview credential vault', () => {
  it('consumes the server environment secret before child processes inherit it', () => {
    const token = 'a'.repeat(64);
    const originalDataDir = process.env.ZERONE_DATA_DIR;
    const temporaryDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-vault-'));
    process.env.ZERONE_DATA_DIR = temporaryDataDir;
    try {
      process.env.ZERONE_PREVIEW_REQUEST_CREDENTIAL = token;
      initializePreviewCredential();
      assert.equal(process.env.ZERONE_PREVIEW_REQUEST_CREDENTIAL, undefined);
      const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String("ZERONE_PREVIEW_REQUEST_CREDENTIAL" in process.env))'], { encoding: 'utf8' });
      assert.equal(child.status, 0);
      assert.equal(child.stdout, 'false');
      initializePreviewCredential();
      const url = 'http://127.0.0.1:3190/api/files/secure-preview?session=one';
      const proof = createPreviewRequestProof(token, 'GET', url);
      assert.equal(consumePreviewRequestProof(proof, 'GET', url), true);
      assert.equal(consumePreviewRequestProof(proof, 'GET', url), false);
    } finally {
      closeDb();
      if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR; else process.env.ZERONE_DATA_DIR = originalDataDir;
      fs.rmSync(temporaryDataDir, { recursive: true, force: true });
    }
  });
});
