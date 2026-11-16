import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { SqlitePreviewProofStore } from '../../lib/preview-proof-replay-store';
import { createPreviewRequestProof, PreviewRequestProofVerifier } from '../../lib/preview-request-proof';

describe('cross-connection preview proof replay store', () => {
  it('atomically rejects the same nonce from a second database connection', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-proof-'));
    const file = path.join(directory, 'proofs.sqlite');
    const a = new Database(file);
    const b = new Database(file);
    try {
      const first = new SqlitePreviewProofStore(a, 'scope');
      const second = new SqlitePreviewProofStore(b, 'scope');
      const secret = 'a'.repeat(64);
      const url = 'http://127.0.0.1:3000/api/files/secure-preview?x=1';
      const signed = createPreviewRequestProof(secret, 'GET', url, 1000);
      const verifierA = new PreviewRequestProofVerifier(secret, () => 1000, first.claim.bind(first));
      const verifierB = new PreviewRequestProofVerifier(secret, () => 1000, second.claim.bind(second));
      assert.equal(verifierA.consume(signed, 'GET', url), true);
      assert.equal(verifierB.consume(signed, 'GET', url), false);
      assert.equal(first.claim('nonce', 1010, 1000), true);
      assert.equal(second.claim('nonce', 1010, 1000), false);
      assert.equal(second.claim('other', 1010, 1000), true);
      const script = 'const D=require("better-sqlite3"),{SqlitePreviewProofStore}=require("./src/lib/preview-proof-replay-store.ts");const db=new D(process.argv[1]);process.stdout.write(String(new SqlitePreviewProofStore(db,"scope").claim("nonce",1010,1000)));db.close()';
      const child = spawnSync(process.execPath, ['--import', 'tsx', '-e', script, file], { encoding: 'utf8' });
      assert.equal(child.status, 0, child.stderr);
      assert.equal(child.stdout, 'false');
    } finally {
      a.close(); b.close(); fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  it('fails closed on wall-clock rollback after expired nonce cleanup', () => {
    const db = new Database(':memory:');
    try {
      const store = new SqlitePreviewProofStore(db, 'scope');
      assert.equal(store.claim('old', 1010, 1000), true);
      assert.equal(store.claim('new', 1100, 1020), true);
      assert.equal(store.claim('old', 1010, 1000), false);
      assert.equal(new SqlitePreviewProofStore(db, 'another-scope').claim('different', 1010, 1000), false);
    } finally { db.close(); }
  });
});
