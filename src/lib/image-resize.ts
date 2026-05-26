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
    const needsResize = longEdge > maxLongEdge;

    if (mimeType === 'image/jpeg' && !needsResize) {
      return { data: base64, type: originalType };
    }

    let pipeline = sharp(buffer).flatten({ background: { r: 255, g: 255, b: 255 } });

    if (needsResize) {
      pipeline = pipeline.resize({
        width: maxLongEdge,
        height: maxLongEdge,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }

    const outputBuffer = await pipeline.jpeg({ quality: 85 }).toBuffer();
    const outWidth = needsResize ? Math.round(width * maxLongEdge / longEdge) : width;
    const outHeight = needsResize ? Math.round(height * maxLongEdge / longEdge) : height;
    console.info(`[image-resize] ${width}x${height} ${mimeType.split('/')[1].toUpperCase()} → ${outWidth}x${outHeight} JPEG ${Math.round(outputBuffer.length / 1024)}KB`);
    return {
      data: outputBuffer.toString('base64'),
      type: 'image/jpeg',
    };
  } catch (err) {
    console.warn('[image-resize] failed to resize image, returning original:', err);
    return { data: base64, type: originalType };
  }
}
