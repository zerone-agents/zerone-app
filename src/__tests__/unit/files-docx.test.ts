import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs/promises';

import { isDocxFile, isUnsupportedFile, readDocxFile } from '../../lib/files';

describe('isDocxFile', () => {
  it('returns true for .docx extension', () => {
    assert.equal(isDocxFile('document.docx'), true);
  });

  it('returns true for .DOCX (case insensitive)', () => {
    assert.equal(isDocxFile('DOCUMENT.DOCX'), true);
  });

  it('returns true for .Docx (mixed case)', () => {
    assert.equal(isDocxFile('report.Docx'), true);
  });

  it('returns false for .pdf', () => {
    assert.equal(isDocxFile('file.pdf'), false);
  });

  it('returns false for .txt', () => {
    assert.equal(isDocxFile('notes.txt'), false);
  });

  it('returns false for .doc', () => {
    assert.equal(isDocxFile('legacy.doc'), false);
  });
});

describe('isUnsupportedFile — docx removed from unsupported', () => {
  it('returns false for .docx (no longer unsupported)', () => {
    assert.equal(isUnsupportedFile('document.docx'), false);
  });

  it('returns true for .doc (still unsupported)', () => {
    assert.equal(isUnsupportedFile('legacy.doc'), true);
  });
});

describe('readDocxFile', () => {
  it('throws for non-existent files', async () => {
    await assert.rejects(
      () => readDocxFile('/nonexistent/path/file.docx'),
      { message: 'File not found: /nonexistent/path/file.docx' },
    );
  });

  it('returns stub content for a valid docx file', async () => {
    const tmpDir = await fs.mkdtemp('/tmp/docx-test-');
    const tmpFile = path.join(tmpDir, 'test.docx');
    await fs.writeFile(tmpFile, Buffer.from('PK\x03\x04'));

    try {
      const result = await readDocxFile(tmpFile);
      assert.equal(result.content, '<p>TODO: mammoth conversion</p>');
    } finally {
      await fs.rm(tmpDir, { recursive: true });
    }
  });

  it('throws for a directory path', async () => {
    const tmpDir = await fs.mkdtemp('/tmp/docx-test-');

    try {
      await assert.rejects(
        () => readDocxFile(tmpDir),
        { message: `Not a file: ${tmpDir}` },
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true });
    }
  });
});
