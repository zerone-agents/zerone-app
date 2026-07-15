import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';
import type { NextRequest } from 'next/server';

describe('File content API security', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
  const projectDir = path.join(tmpDir, 'myproject');
  const secretFile = path.join(tmpDir, 'secret.txt');

  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'index.ts'), 'console.log("hello");\n');
  fs.writeFileSync(secretFile, 'TOP SECRET\n');

  async function createNextRequest(url: string): Promise<NextRequest> {
    const { NextRequest: Req } = await import('next/server');
    return new Req(url) as NextRequest;
  }

  it('should allow reading files inside project with baseDir', async () => {
    const filePath = path.join(projectDir, 'index.ts');
    const url = new URL('http://localhost/api/files/content');
    url.searchParams.set('path', filePath);
    url.searchParams.set('baseDir', projectDir);

    const req = await createNextRequest(url.toString());
    const { GET } = await import('../../app/api/files/content/route');
    const res = await GET(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.content, 'console.log("hello");\n');
  });

  it('should reject paths outside baseDir', async () => {
    const url = new URL('http://localhost/api/files/content');
    url.searchParams.set('path', secretFile);
    url.searchParams.set('baseDir', projectDir);

    const req = await createNextRequest(url.toString());
    const { GET } = await import('../../app/api/files/content/route');
    const res = await GET(req);
    assert.equal(res.status, 403);
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
