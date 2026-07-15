import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

import { writeFileContent } from '../../lib/files';

describe('writeFileContent', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-test-'));
  const testFile = path.join(tmpDir, 'test.txt');

  it('should write content to a file', async () => {
    fs.writeFileSync(testFile, 'original');
    await writeFileContent(testFile, 'updated content');
    const content = fs.readFileSync(testFile, 'utf-8');
    assert.equal(content, 'updated content');
  });

  it('should throw for non-existent file', async () => {
    await assert.rejects(
      writeFileContent(path.join(tmpDir, 'nonexistent.txt'), 'x'),
      /File not found/
    );
  });

  it('should throw for directory path', async () => {
    const subDir = path.join(tmpDir, 'subdir');
    fs.mkdirSync(subDir, { recursive: true });
    await assert.rejects(
      writeFileContent(subDir, 'x'),
      /Not a file/
    );
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
