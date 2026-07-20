import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  dataUrlToFileAttachment,
  inferExtensionFromMimeType,
  normalizeAttachmentFilename,
} from '../../lib/file-utils';

describe('file-utils attachment conversion', () => {
  it('infers file extensions from common image mime types', () => {
    assert.equal(inferExtensionFromMimeType('image/png'), '.png');
    assert.equal(inferExtensionFromMimeType('image/jpeg'), '.jpg');
    assert.equal(inferExtensionFromMimeType('image/webp'), '.webp');
    assert.equal(inferExtensionFromMimeType('application/octet-stream'), '');
  });

  it('normalizes empty pasted image filenames', () => {
    assert.equal(normalizeAttachmentFilename('', 'image/png'), 'pasted-image.png');
    assert.equal(normalizeAttachmentFilename('Screenshot', 'image/png'), 'Screenshot.png');
    assert.equal(normalizeAttachmentFilename('photo.jpg', 'image/jpeg'), 'photo.jpg');
  });

  it('converts data URLs into file attachments', async () => {
    const attachment = await dataUrlToFileAttachment(
      'data:image/png;base64,YWJj',
      '',
      'image/png',
    );

    assert.equal(attachment.name, 'pasted-image.png');
    assert.equal(attachment.type, 'image/png');
    assert.equal(attachment.size, 3);
    assert.equal(attachment.data, 'YWJj');
  });

  it('converts blob URLs into file attachments', async () => {
    const blob = new Blob(['abc'], { type: 'image/png' });
    const blobUrl = URL.createObjectURL(blob);

    try {
      const attachment = await dataUrlToFileAttachment(blobUrl, '', 'image/png');

      assert.equal(attachment.name, 'pasted-image.png');
      assert.equal(attachment.type, 'image/png');
      assert.equal(attachment.size, 3);
      assert.equal(attachment.data, 'YWJj');
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  });
});
