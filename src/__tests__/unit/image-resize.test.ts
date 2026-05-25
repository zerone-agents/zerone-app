import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { resizeImageBase64 } from '../../lib/image-resize';

async function createTestImageBase64(
  width: number,
  height: number,
  format: 'jpeg' | 'png' | 'webp' = 'png',
  hasAlpha: boolean = false,
): Promise<string> {
  const channels = hasAlpha ? 4 : 3;
  const raw = Buffer.alloc(width * height * channels, hasAlpha ? 128 : 200);
  let pipeline = sharp(raw, { raw: { width, height, channels } });
  switch (format) {
    case 'jpeg':
      pipeline = pipeline.jpeg();
      break;
    case 'webp':
      pipeline = pipeline.webp();
      break;
    default:
      pipeline = pipeline.png();
      break;
  }
  const buf = await pipeline.toBuffer();
  return buf.toString('base64');
}

describe('image-resize', () => {
  it('small image returns original data unchanged', async () => {
    const data = await createTestImageBase64(100, 100, 'jpeg');
    const result = await resizeImageBase64(data, 'image/jpeg');
    assert.equal(result.data, data);
    assert.equal(result.type, 'image/jpeg');
  });

  it('large landscape JPEG resized to max long edge', async () => {
    const data = await createTestImageBase64(3000, 2000, 'jpeg');
    const result = await resizeImageBase64(data, 'image/jpeg');
    assert.equal(result.type, 'image/jpeg');
    assert.notEqual(result.data, data);
    const meta = await sharp(Buffer.from(result.data, 'base64')).metadata();
    assert.equal(meta.width, 1568);
    assert.ok(meta.height! < 1568);
  });

  it('large portrait PNG resized to max long edge', async () => {
    const data = await createTestImageBase64(1500, 4000, 'png');
    const result = await resizeImageBase64(data, 'image/png');
    assert.equal(result.type, 'image/png');
    assert.notEqual(result.data, data);
    const meta = await sharp(Buffer.from(result.data, 'base64')).metadata();
    assert.equal(meta.height, 1568);
    assert.ok(meta.width! < 1568);
  });

  it('square image resized to 1568x1568', async () => {
    const data = await createTestImageBase64(3000, 3000, 'jpeg');
    const result = await resizeImageBase64(data, 'image/jpeg');
    const meta = await sharp(Buffer.from(result.data, 'base64')).metadata();
    assert.equal(meta.width, 1568);
    assert.equal(meta.height, 1568);
  });

  it('RGBA PNG preserves alpha channel', async () => {
    const data = await createTestImageBase64(2000, 2000, 'png', true);
    const result = await resizeImageBase64(data, 'image/png');
    const meta = await sharp(Buffer.from(result.data, 'base64')).metadata();
    assert.equal(meta.channels, 4);
  });

  it('invalid base64 falls back to original data', async () => {
    const bad = 'not-valid-base64!!!';
    const result = await resizeImageBase64(bad, 'image/jpeg');
    assert.equal(result.data, bad);
    assert.equal(result.type, 'image/jpeg');
  });

  it('unknown MIME type maps to image/png', async () => {
    const data = await createTestImageBase64(100, 100, 'png');
    const result = await resizeImageBase64(data, 'image/bmp');
    assert.equal(result.type, 'image/png');
  });
});
