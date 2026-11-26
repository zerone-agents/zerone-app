import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { inspectPreviewZip } from '../../lib/preview-zip-inspection';

const limits = { maxEntries: 4, maxEntryBytes: 128, maxTotalBytes: 256, maxDepth: 1 };
async function zip(entries: Record<string, string | Buffer>) {
  const archive = new JSZip();
  for (const [name, contents] of Object.entries(entries)) archive.file(name, contents);
  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describe('preview ZIP inspection', () => {
  it('rejects Office relationships that load external resources but allows safe hyperlinks', async () => {
    const ns = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const type = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
    const doc = (relationship: string) => `<Relationships xmlns="${ns}">${relationship}</Relationships>`;
    const generous = { maxEntries: 20, maxEntryBytes: 4096, maxTotalBytes: 8192, maxDepth: 2 };
    await inspectPreviewZip(await zip({ 'word/document.xml': '<document/>', 'word/_rels/document.xml.rels': doc(`<Relationship Id="r1" Type="${type}hyperlink" TargetMode="External" Target="https://example.com"/>`) }), generous);
    await assert.rejects(inspectPreviewZip(await zip({ 'word/document.xml': '<document/>', 'word/_rels/document.xml.rels': doc(`<Relationship Id="r1" Type="${type}image" TargetMode="External" Target="https://example.com/tracker"/>`) }), generous), /external/i);
    await assert.rejects(inspectPreviewZip(await zip({ 'word/document.xml': '<document/>', 'word/_rels/document.xml.rels': doc(`<Relationship Id="r1" Type="${type}hyperlink" TargetMode="External" Target="file:///private"/>`) }), generous), /external/i);
    await assert.rejects(inspectPreviewZip(await zip({ 'xl/workbook.xml': '<workbook/>', 'xl/_rels/workbook.xml.rels': doc(`<Relationship Id="r1" Type="${type}image" Target="https&#58;//example.com/tracker"/>`) }), generous), /external/i);
    await assert.rejects(inspectPreviewZip(await zip({ 'ppt/presentation.xml': '<presentation/>', 'ppt/_rels/presentation.xml.rels': '<!DOCTYPE Relationships [<!ENTITY x "boom">]><Relationships/>' }), generous), /unsafe/i);
  });
  it('accepts small archives and rejects oversized expanded data', async () => {
    await inspectPreviewZip(await zip({ 'a.txt': 'hello' }), limits);
    await inspectPreviewZip(await zip({ '中文.txt': 'hello' }), limits);
    await assert.rejects(inspectPreviewZip(await zip({ 'a.txt': 'x'.repeat(1000) }), limits), /size/i);
  });
  it('counts nested entries and expansion across the entire tree', async () => {
    const inner = await zip({ 'a.txt': 'x', 'b.txt': 'x' });
    const nestedLimits = { ...limits, maxEntryBytes: 2048, maxTotalBytes: 4096 };
    await assert.rejects(inspectPreviewZip(await zip({ 'inner.zip': inner, 'a': '', 'b': '' }), nestedLimits), /entries/i);
    const twice = await zip({ 'inner.zip': inner });
    await assert.rejects(inspectPreviewZip(await zip({ 'nested.zip': twice }), nestedLimits), /depth/i);
    const empty = await zip({});
    await assert.rejects(inspectPreviewZip(await zip({ 'empty.zip': empty }), { ...nestedLimits, maxDepth: 0 }), /depth/i);
  });
  it('rejects paths that escape the archive', async () => {
    await assert.rejects(inspectPreviewZip(await zip({ '../escape': 'x' }), limits), /path|filename|relative/i);
  });
  it('rejects duplicate names which downstream parsers may interpret differently', async () => {
    const archive = await zip({ 'a.txt': 'first', 'b.txt': 'second' });
    const secondLocal = archive.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), 4);
    const firstCentral = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const secondCentral = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), firstCentral + 4);
    archive[secondLocal + 30] = 'a'.charCodeAt(0);
    archive[secondCentral + 46] = 'a'.charCodeAt(0);
    await assert.rejects(inspectPreviewZip(archive, limits), /duplicate/i);
  });
  it('rejects disagreement between local and central entry names', async () => {
    const archive = await zip({ 'a.txt': 'content' });
    archive[30] = 'b'.charCodeAt(0);
    await assert.rejects(inspectPreviewZip(archive, limits), /header/i);
  });
  it('rejects symbolic links and encrypted entries', async () => {
    const archive = new JSZip();
    archive.file('link', 'target', { unixPermissions: 0o120777 });
    const symlink = await archive.generateAsync({ type: 'nodebuffer', platform: 'UNIX' });
    await assert.rejects(inspectPreviewZip(symlink, limits), /symbolic/i);
    const encrypted = await zip({ 'a.txt': 'hello' });
    const central = encrypted.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    encrypted.writeUInt16LE(encrypted.readUInt16LE(central + 8) | 1, central + 8);
    await assert.rejects(inspectPreviewZip(encrypted, limits), /unsupported|encrypt/i);
  });
  it('rejects directory entries that claim to contain data', async () => {
    const archive = await zip({ 'aX': 'hidden content' });
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive[30 + 1] = '/'.charCodeAt(0);
    archive[central + 46 + 1] = '/'.charCodeAt(0);
    await assert.rejects(inspectPreviewZip(archive, limits), /directory|size|data/i);
  });
  it('rejects compressed data whose actual expansion exceeds a forged size', async () => {
    const archive = await zip({ 'a.txt': 'x'.repeat(1000) });
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE(1, central + 24);
    await assert.rejects(inspectPreviewZip(archive, limits), /size|bytes/i);
  });
  it('fails closed for nested compression formats without bounded inspection', async () => {
    for (const signature of [
      Buffer.from('BZh9'), Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0]),
      Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), Buffer.from('Rar!\x1a\x07\x00', 'binary'),
    ]) {
      await assert.rejects(inspectPreviewZip(await zip({ 'payload': signature }), limits), /unsupported/i);
    }
  });
  it('rejects nested archives whose filename and signature disagree', async () => {
    const inner = await zip({ 'a': 'text' });
    const generous = { maxEntries: 10, maxEntryBytes: 2048, maxTotalBytes: 4096, maxDepth: 2 };
    await assert.rejects(inspectPreviewZip(await zip({ 'nested.zip': Buffer.concat([Buffer.from('prefix'), inner]) }), generous), /signature/i);
    await assert.rejects(inspectPreviewZip(await zip({ 'document.docx': 'not a zip' }), generous), /signature/i);
    await assert.rejects(inspectPreviewZip(await zip({ 'nested.tar': 'not a tar' }), generous), /signature/i);
    await assert.rejects(inspectPreviewZip(await zip({ 'nested.gz': 'not gzip' }), generous), /signature/i);
  });
});
