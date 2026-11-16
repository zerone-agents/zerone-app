import { fetchRelativePreviewAsset } from './preview-relative-assets';

const MAX_IMAGE_COUNT = 20;
const MAX_EMBEDDED_IMAGE_BYTES = 20 * 1024 * 1024;

/** Shared bounded, session-scoped image resolution for document previews. */
export function createPreviewAssetResolver(options: {
  sessionId: string;
  filePath: string;
  signal?: AbortSignal;
  fetchAsset?: typeof fetchRelativePreviewAsset;
}) {
  const allowed = new Set<string>();
  const cache = new Map<string, string | undefined>();
  const fetchAsset = options.fetchAsset ?? fetchRelativePreviewAsset;
  let attempted = 0, embeddedBytes = 0, embeddedCount = 0, disposed = false;
  return {
    async resolve(reference: string): Promise<string | undefined> {
      if (disposed || options.signal?.aborted) throw new Error('Preview cancelled');
      let url = cache.get(reference);
      if (!cache.has(reference)) {
        if (attempted++ < MAX_IMAGE_COUNT && embeddedCount < MAX_IMAGE_COUNT) {
          try {
            url = await fetchAsset(options.sessionId, options.filePath, reference, options.signal,
              size => Math.ceil(size / 3) * 4 + 32 <= MAX_EMBEDDED_IMAGE_BYTES - embeddedBytes);
          } catch {
            if (options.signal?.aborted || disposed) throw new Error('Preview cancelled');
          }
        }
        if (disposed || options.signal?.aborted) throw new Error('Preview cancelled');
        cache.set(reference, url);
      }
      if (url && /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[a-z0-9+/=]+$/i.test(url) &&
          embeddedCount < MAX_IMAGE_COUNT && url.length <= MAX_EMBEDDED_IMAGE_BYTES - embeddedBytes) {
        embeddedBytes += url.length;
        embeddedCount++;
        allowed.add(url);
        return url;
      }
      return undefined;
    },
    has(url: string): boolean { return allowed.has(url); },
    dispose(): void { disposed = true; allowed.clear(); cache.clear(); },
  };
}
