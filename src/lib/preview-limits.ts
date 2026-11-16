export const PREVIEW_SOURCE_MAX_BYTES = 10 * 1024 * 1024;
export class PreviewSourceLimitError extends RangeError {}

/** Validate before reading a file or handing its bytes to a viewer. */
export function validatePreviewSource(sizeBytes: number): void {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > PREVIEW_SOURCE_MAX_BYTES) {
    throw new PreviewSourceLimitError('File exceeds the preview size limit or has an invalid size');
  }
}
