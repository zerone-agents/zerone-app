import { rasterPreviewMime } from './preview-relative-assets';
import { sanitizePreviewSvg } from './preview-safe-svg';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function attachmentImageGridClass(count: number): string {
  return count === 1 ? 'grid-cols-1 max-w-xs' : count === 2 ? 'grid-cols-2 max-w-sm' : 'grid-cols-3 max-w-md';
}

export function partitionAttachmentImages<T>(files: T[], urls: Record<number, string>): { images: Array<{ file: T; index: number }>; cards: Array<{ file: T; index: number }> } {
  const images: Array<{ file: T; index: number }> = [];
  const cards: Array<{ file: T; index: number }> = [];
  files.forEach((file, index) => (urls[index] ? images : cards).push({ file, index }));
  return { images, cards };
}

/** Embedded attachment bytes are untrusted even if their metadata says image. */
export function safeAttachmentImage(bytes: Uint8Array<ArrayBuffer>, declaredType: string): { bytes: Uint8Array<ArrayBuffer>; mime: string } | undefined {
  if (bytes.length > MAX_IMAGE_BYTES) return undefined;
  const mime = rasterPreviewMime(bytes);
  if (mime) return { bytes, mime };
  if (declaredType.toLowerCase() !== 'image/svg+xml' || bytes.length > 1024 * 1024) return undefined;
  try {
    const svg = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { bytes: new TextEncoder().encode(sanitizePreviewSvg(svg)), mime: 'image/svg+xml' };
  } catch { return undefined; }
}

export function decodeEmbeddedAttachmentImage(data: string, declaredType = ''): { bytes: Uint8Array<ArrayBuffer>; mime: string } | undefined {
  if (!data || data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) return undefined;
  try {
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    return safeAttachmentImage(bytes, declaredType);
  } catch { return undefined; }
}
