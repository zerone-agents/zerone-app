import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { readHtmlPreview } from '../../lib/files';

describe('readHtmlPreview', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-html-preview-'));
  const projectDir = path.join(tmpDir, 'project');
  const siblingDir = path.join(tmpDir, 'sibling');
  const imageData = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  before(() => {
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'assets', 'logo.png'), imageData);
    fs.writeFileSync(path.join(siblingDir, 'secret.png'), imageData);
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not corrupt other attributes that contain the same filename string', async () => {
    const htmlPath = path.join(projectDir, 'same-filename.html');
    fs.writeFileSync(htmlPath, '<img alt="assets/logo.png" src="assets/logo.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.type, 'text');
    assert.ok(preview.content?.includes('data:image/png;base64,'));
    assert.ok(preview.content?.includes('alt="assets/logo.png"'));
    assert.ok(!preview.content?.includes('src="assets/logo.png"'));
  });

  it('inlines a relative image src as base64 data URL', async () => {
    const htmlPath = path.join(projectDir, 'relative.html');
    fs.writeFileSync(htmlPath, '<img src="assets/logo.png" alt="logo">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.type, 'text');
    assert.ok(preview.content?.includes('data:image/png;base64,'));
    assert.ok(!preview.content?.includes('assets/logo.png'));
  });

  it('keeps absolute http(s) URLs unchanged', async () => {
    const htmlPath = path.join(projectDir, 'external.html');
    fs.writeFileSync(htmlPath, '<img src="https://example.com/img.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="https://example.com/img.png">');
  });

  it('keeps data URLs unchanged', async () => {
    const htmlPath = path.join(projectDir, 'data.html');
    fs.writeFileSync(htmlPath, '<img src="data:image/png;base64,abc">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="data:image/png;base64,abc">');
  });

  it('does not read non-image extensions', async () => {
    const secretPath = path.join(projectDir, 'secret.txt');
    fs.writeFileSync(secretPath, 'TOP SECRET');
    const htmlPath = path.join(projectDir, 'non-image.html');
    fs.writeFileSync(htmlPath, '<img src="secret.txt">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="secret.txt">');
  });

  it('keeps original src when image is missing', async () => {
    const htmlPath = path.join(projectDir, 'missing.html');
    fs.writeFileSync(htmlPath, '<img src="assets/missing.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="assets/missing.png">');
  });

  it('keeps original src when image exceeds max byte limit', async () => {
    const htmlPath = path.join(projectDir, 'large.html');
    fs.writeFileSync(htmlPath, '<img src="assets/logo.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir, 1);
    assert.equal(preview.content, '<img src="assets/logo.png">');
  });

  it('blocks path traversal via ../', async () => {
    const htmlPath = path.join(projectDir, 'traversal.html');
    fs.writeFileSync(htmlPath, '<img src="../sibling/secret.png">');
    const preview = await readHtmlPreview(htmlPath, projectDir);
    assert.equal(preview.content, '<img src="../sibling/secret.png">');
  });
});
