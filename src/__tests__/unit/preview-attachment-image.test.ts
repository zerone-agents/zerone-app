import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachmentImageGridClass, decodeEmbeddedAttachmentImage, partitionAttachmentImages } from '../../lib/preview-attachment-image';

test('embedded attachments must be bounded, valid base64 and recognized raster images', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(decodeEmbeddedAttachmentImage(png.toString('base64'))?.mime, 'image/png');
  assert.equal(decodeEmbeddedAttachmentImage(Buffer.from('<svg/>').toString('base64')), undefined);
  assert.equal(decodeEmbeddedAttachmentImage('!invalid'), undefined);
  assert.equal(decodeEmbeddedAttachmentImage('A'.repeat(14_000_000)), undefined);
});

test('SVG attachments are sanitized before display', () => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg"><script>bad()</script><rect width="2" onclick="bad()"/></svg>';
  const result = decodeEmbeddedAttachmentImage(Buffer.from(source).toString('base64'), 'image/svg+xml');
  assert.equal(result?.mime, 'image/svg+xml');
  assert.doesNotMatch(new TextDecoder().decode(result!.bytes), /script|onclick/);
  assert.equal(decodeEmbeddedAttachmentImage(Buffer.from('<!DOCTYPE svg><svg/>').toString('base64'), 'image/svg+xml'), undefined);
});

test('unavailable image attachments remain visible as file cards', () => {
  const files = [{ id: 'loaded' }, { id: 'denied' }, { id: 'document' }];
  assert.deepEqual(partitionAttachmentImages(files, { 0: 'blob:loaded' }), {
    images: [{ file: files[0], index: 0 }], cards: [{ file: files[1], index: 1 }, { file: files[2], index: 2 }],
  });
});

test('duplicate attachment IDs do not share image state', () => {
  const files = [{ id: 'same' }, { id: 'same' }];
  assert.deepEqual(partitionAttachmentImages(files, { 0: 'blob:first' }), {
    images: [{ file: files[0], index: 0 }], cards: [{ file: files[1], index: 1 }],
  });
});

test('image layouts retain the existing one, two and three-column behavior', () => {
  assert.equal(attachmentImageGridClass(1), 'grid-cols-1 max-w-xs');
  assert.equal(attachmentImageGridClass(2), 'grid-cols-2 max-w-sm');
  assert.equal(attachmentImageGridClass(3), 'grid-cols-3 max-w-md');
});
