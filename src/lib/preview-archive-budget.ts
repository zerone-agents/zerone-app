export interface PreviewArchiveLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxDepth: number;
}

export const DEFAULT_PREVIEW_ARCHIVE_LIMITS: PreviewArchiveLimits = {
  maxEntries: 1000,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
  maxDepth: 2,
};
export const MAX_TAR_CONTAINER_BYTES = DEFAULT_PREVIEW_ARCHIVE_LIMITS.maxTotalBytes + DEFAULT_PREVIEW_ARCHIVE_LIMITS.maxEntries * 1024 + 65536;

/** Shared across the whole archive tree; callers must report every decompressed chunk. */
export class PreviewArchiveBudget {
  private entries = 0;
  private totalBytes = 0;
  private failed = false;

  constructor(private readonly limits: PreviewArchiveLimits = DEFAULT_PREVIEW_ARCHIVE_LIMITS) {
    if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 0)) {
      throw new RangeError('Invalid archive limits');
    }
  }

  get maxEntryBytes(): number { return this.limits.maxEntryBytes; }
  get maxTarContainerBytes(): number {
    return Math.min(MAX_TAR_CONTAINER_BYTES, this.limits.maxTotalBytes + this.limits.maxEntries * 1024 + 65536);
  }

  startEntry(depth: number): { addBytes: (size: number) => void } {
    if (this.failed) throw new Error('Archive budget already exceeded');
    this.checkDepth(depth);
    if (++this.entries > this.limits.maxEntries) return this.reject('Archive entries exceeded');
    let entryBytes = 0;
    return {
      addBytes: (size) => {
        if (this.failed) throw new Error('Archive budget already exceeded');
        if (!Number.isSafeInteger(size) || size < 0) return this.reject('Invalid archive byte count');
        if (size > this.limits.maxEntryBytes - entryBytes) return this.reject('Archive entry size exceeded');
        if (size > this.limits.maxTotalBytes - this.totalBytes) return this.reject('Archive total size exceeded');
        entryBytes += size;
        this.totalBytes += size;
      },
    };
  }

  checkDepth(depth: number): void {
    if (this.failed) throw new Error('Archive budget already exceeded');
    if (!Number.isSafeInteger(depth) || depth < 0 || depth > this.limits.maxDepth) this.reject('Archive depth exceeded');
  }

  private reject(message: string): never {
    this.failed = true;
    throw new RangeError(message);
  }
}
