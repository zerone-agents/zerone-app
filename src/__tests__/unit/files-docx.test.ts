import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs/promises';

import { isDocxFile, isTextFile, readDocxFile } from '../../lib/files';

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

describe('isTextFile — whitelist logic', () => {
  it('returns true for .ts', () => {
    assert.equal(isTextFile('src/app.ts'), true);
  });

  it('returns true for .json', () => {
    assert.equal(isTextFile('package.json'), true);
  });

  it('returns true for .md', () => {
    assert.equal(isTextFile('README.md'), true);
  });

  it('returns true for .log', () => {
    assert.equal(isTextFile('debug.log'), true);
  });

  it('returns true for .csv', () => {
    assert.equal(isTextFile('data.csv'), true);
  });

  it('returns true for .conf', () => {
    assert.equal(isTextFile('nginx.conf'), true);
  });

  it('returns false for .docx (not text)', () => {
    assert.equal(isTextFile('document.docx'), false);
  });

  it('returns false for .exe (binary)', () => {
    assert.equal(isTextFile('app.exe'), false);
  });

  it('returns false for .DS_Store (no extension match)', () => {
    assert.equal(isTextFile('.DS_Store'), false);
  });
});

describe('readDocxFile', () => {
  it('throws for non-existent files', async () => {
    await assert.rejects(
      () => readDocxFile('/nonexistent/path/file.docx'),
      { message: 'File not found: /nonexistent/path/file.docx' },
    );
  });

  it('converts a valid docx file to HTML', async () => {
    const tmpDir = await fs.mkdtemp('/tmp/docx-test-');
    const tmpFile = path.join(tmpDir, 'test.docx');
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
    zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
</Relationships>`);
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r>
        <w:t>Hello World</w:t>
      </w:r>
    </w:p>
  </w:body>
</w:document>`);
    zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);

    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    await fs.writeFile(tmpFile, buf);

    try {
      const result = await readDocxFile(tmpFile);
      assert.ok(result.content.includes('Hello World'), `Expected HTML to contain "Hello World", got: ${result.content}`);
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
