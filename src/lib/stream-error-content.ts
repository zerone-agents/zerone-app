import type { SessionStreamSnapshot } from '@/types';

type StreamError = Pick<SessionStreamSnapshot, 'error' | 'errorCode' | 'errorParams'>;

/** Keep error data locale-neutral for both live rendering and persistence. */
export function getStreamErrorContent(snapshot: StreamError | null | undefined): string | null {
  if (!snapshot) return null;
  const { error, errorCode, errorParams } = snapshot;
  if (error) {
    try {
      const data: unknown = JSON.parse(error);
      // Structured event payloads contain their own codes, hints and diagnostics.
      // A snapshot's fallback code must not replace that richer information.
      if (data && typeof data === 'object' && !Array.isArray(data)) return error;
    } catch { /* Legacy plaintext error; use its translation code when available. */ }
  }
  if (errorCode) {
    return JSON.stringify({ errorCode, errorParams: errorParams ?? (error ? { message: error } : undefined) });
  }
  return error || null;
}
