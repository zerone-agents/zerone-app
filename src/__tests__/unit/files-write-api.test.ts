import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';
import type { NextRequest } from 'next/server';

describe('File write API security', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
  const projectDir = path.join(tmpDir, 'myproject');
  const secretFile = path.join(tmpDir, 'secret.txt');

  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'index.ts'), 'console.log("hello");\n');
  fs.writeFileSync(secretFile, 'TOP SECRET\n');

  it('should write content to file inside project', async () => {
    const filePath = path.join(projectDir, 'index.ts');
    const req = new Request('http://localhost/api/files/write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, content: 'updated', baseDir: projectDir }),
    });

    const { POST } = await import('../../app/api/files/write/route');
    const res = await POST(req as unknown as NextRequest);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);

    const content = fs.readFileSync(filePath, 'utf-8');
    assert.equal(content, 'updated');
  });

  it('should reject writing outside baseDir', async () => {
    const req = new Request('http://localhost/api/files/write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: secretFile, content: 'hacked', baseDir: projectDir }),
    });

    const { POST } = await import('../../app/api/files/write/route');
    const res = await POST(req as unknown as NextRequest);
    assert.equal(res.status, 403);
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
