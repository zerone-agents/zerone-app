export type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

const DEFAULT_MAX_LONG_EDGE = 1568;

type SharpFactory = (input?: Buffer | string) => import('sharp').Sharp;

let _sharp: SharpFactory | null | undefined;

async function loadSharp(): Promise<SharpFactory | null> {
  if (_sharp !== undefined) return _sharp;
  try {
    const loaded = await import('sharp');
    const fn: unknown = typeof loaded === 'function' ? loaded : loaded.default ?? loaded;
    _sharp = fn as SharpFactory;
  } catch {
    console.warn('[image-resize] sharp not available, image resizing disabled');
    _sharp = null;
  }
  return _sharp;
}

type SharpFormat = 'jpeg' | 'png' | 'webp';

const MIME_TO_SHARP_FORMAT: Record<string, SharpFormat> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'png',
};

function normalizeType(mimeType: string): ImageMediaType {
  if (mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/gif' || mimeType === 'image/webp') {
    return mimeType;
  }
  return 'image/png';
}

export async function resizeImageBase64(
  base64: string,
  mimeType: string,
  maxLongEdge: number = DEFAULT_MAX_LONG_EDGE,
): Promise<{ data: string; type: ImageMediaType }> {
  const originalType = normalizeType(mimeType);
  const sharp = await loadSharp();
  if (!sharp) return { data: base64, type: originalType };

  try {
    const buffer = Buffer.from(base64, 'base64');
    const metadata = await sharp(buffer).metadata();
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    const longEdge = Math.max(width, height);

    if (longEdge <= maxLongEdge) {
      return { data: base64, type: originalType };
    }

    const sharpFormat = MIME_TO_SHARP_FORMAT[mimeType] ?? 'png';
    let pipeline = sharp(buffer).resize({
      width: maxLongEdge,
      height: maxLongEdge,
      fit: 'inside',
      withoutEnlargement: true,
    });

    switch (sharpFormat) {
      case 'jpeg':
        pipeline = pipeline.jpeg({ quality: 85 });
        break;
      case 'webp':
        pipeline = pipeline.webp({ quality: 85 });
        break;
      case 'png':
      default:
        pipeline = pipeline.png();
        break;
    }

    const outputBuffer = await pipeline.toBuffer();
    console.info(`[image-resize] resized ${width}x${height} → output ${outputBuffer.length} bytes (${sharpFormat})`);
    return {
      data: outputBuffer.toString('base64'),
      type: sharpFormat === 'jpeg' ? 'image/jpeg' : sharpFormat === 'webp' ? 'image/webp' : 'image/png',
    };
  } catch (err) {
    console.warn('[image-resize] failed to resize image, returning original:', err);
    return { data: base64, type: originalType };
  }
}
