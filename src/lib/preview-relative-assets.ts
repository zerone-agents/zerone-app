import { sanitizePreviewSvg } from './preview-safe-svg';
const PREVIEW_ASSET_MAX_BYTES = 10 * 1024 * 1024;

/** Resolve a relative reference only; the server must still authorize its real path. */
export function resolveRelativePreviewAsset(filePath: string, reference: string): string | undefined {
  if (!reference || /^[a-z][a-z0-9+.-]*:/i.test(reference) || /^[\\/]/.test(reference) || reference.startsWith('#')) return undefined;
  let decoded: string;
  try { decoded = decodeURIComponent(reference.split(/[?#]/, 1)[0]); } catch { return undefined; }
  if (!decoded || decoded.includes('\\') || /[\x00-\x1f\x7f]/.test(decoded) || decoded.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(decoded)) return undefined;
  const normalizedFile = filePath.replace(/\\/g, '/');
  const drive = /^([a-z]:)\//i.exec(normalizedFile)?.[1];
  if (!drive && !normalizedFile.startsWith('/')) return undefined;
  const root = drive ? `${drive}/` : '/';
  const remainder = drive ? normalizedFile.slice(root.length) : normalizedFile.slice(1);
  const parts = remainder.split('/');
  parts.pop();
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { parts.pop(); continue; }
    parts.push(part);
  }
  const resolved = root + parts.join('/');
  return drive ? resolved.replace(/\//g, '\\') : resolved;
}

/** Reject files masquerading as raster images, especially SVG/HTML. */
export function rasterPreviewMime(bytes: Uint8Array): string | undefined {
  const starts = (signature: number[]) => signature.every((value, index) => bytes[index] === value);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

/** Fetch through the same session authorization as the parent document. */
export async function fetchRelativePreviewAsset(sessionId: string, filePath: string, reference: string, signal?: AbortSignal, acceptSize?: (bytes: number) => boolean): Promise<string | undefined> {
  const resolved = resolveRelativePreviewAsset(filePath, reference);
  if (!sessionId || !resolved) return undefined;
  const query = new URLSearchParams({ session: sessionId, path: resolved });
  const response = await fetch(`/api/files/secure-preview?${query}`, { cache: 'no-store', signal });
  if (!response.ok || response.headers.get('x-preview-status') === 'too-large') {
    await response.body?.cancel().catch(() => {});
    return undefined;
  }
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        return undefined;
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        return undefined;
      }
      size += value.byteLength;
      if (size > PREVIEW_ASSET_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return undefined;
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  let mime = rasterPreviewMime(bytes);
  if (!mime && /\.svg$/i.test(resolved)) {
    try {
      const input = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      bytes = new TextEncoder().encode(sanitizePreviewSvg(input));
      mime = 'image/svg+xml';
    } catch { return undefined; }
  }
  if (!mime || signal?.aborted || (acceptSize && !acceptSize(bytes.length))) return undefined;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}
