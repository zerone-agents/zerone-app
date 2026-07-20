import { nanoid } from 'nanoid';
import type { FileAttachment } from '@/types';

const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
};

export function inferExtensionFromMimeType(mediaType?: string): string {
  if (!mediaType) return '';
  return MIME_EXTENSION_MAP[mediaType.toLowerCase()] || '';
}

export function normalizeAttachmentFilename(filename: string, mediaType?: string): string {
  const trimmed = filename.trim();
  const inferredExtension = inferExtensionFromMimeType(mediaType);

  if (!trimmed) {
    const baseName = mediaType?.startsWith('image/') ? 'pasted-image' : 'pasted-file';
    return `${baseName}${inferredExtension}`;
  }

  if (/\.[A-Za-z0-9]+$/.test(trimmed) || !inferredExtension) {
    return trimmed;
  }

  return `${trimmed}${inferredExtension}`;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';

  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

/**
 * Convert a data URL to a FileAttachment object.
 */
export async function dataUrlToFileAttachment(
  dataUrl: string,
  filename: string,
  mediaType: string,
  sourcePath?: string,
): Promise<FileAttachment> {
  let base64 = '';
  let resolvedType = mediaType || 'application/octet-stream';
  let size = 0;

  if (dataUrl.startsWith('data:')) {
    const commaIndex = dataUrl.indexOf(',');
    const header = commaIndex >= 0 ? dataUrl.slice(0, commaIndex) : dataUrl;
    const payload = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : '';
    const typeMatch = header.match(/^data:([^;,]+)?;base64$/);
    resolvedType = typeMatch?.[1] || resolvedType;
    base64 = payload || (dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl);
    size = Math.ceil((base64.length * 3) / 4);
  } else if (dataUrl.startsWith('blob:')) {
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    resolvedType = blob.type || resolvedType;
    size = blob.size;
    base64 = arrayBufferToBase64(await blob.arrayBuffer());
  } else {
    throw new Error(`Unsupported attachment URL format: ${dataUrl.slice(0, 24)}`);
  }

  const normalizedName = normalizeAttachmentFilename(filename, resolvedType);

  return {
    id: nanoid(),
    name: normalizedName,
    type: resolvedType,
    size,
    data: base64,
    sourcePath,
  };
}
