import { timingSafeEqual } from 'node:crypto';

export const PREVIEW_AUTH_HEADER = 'x-zerone-preview-credential';
export const PREVIEW_BODY_DIGEST_HEADER = 'x-zerone-preview-body-digest';

interface PreviewRequestContext {
  requestUrl: string;
  method: string;
  frameUrl: string;
  requestWebContentsId?: number;
  trustedWebContentsIds: readonly number[];
  isMainFrame: boolean;
  authenticated: boolean;
  port: number;
}

/** This predicate only controls credential injection, not file authorization. */
export function isTrustedPreviewRequest(context: PreviewRequestContext): boolean {
  if (!context.authenticated || !context.isMainFrame || context.requestWebContentsId === undefined || !context.trustedWebContentsIds.includes(context.requestWebContentsId)) return false;
  if (!Number.isInteger(context.port) || context.port <= 0 || context.port > 65535) return false;
  try {
    const origin = `http://127.0.0.1:${context.port}`;
    const request = new URL(context.requestUrl);
    const frame = new URL(context.frameUrl);
    const trustedPage = /^\/chat\/[^/]+\/?$/.test(frame.pathname) || /^\/preview\/?$/.test(frame.pathname);
    const allowedOperation = (context.method === 'GET' && ['/api/files/secure-preview', '/api/files/secure-attachment'].includes(request.pathname)) ||
      (context.method === 'POST' && request.pathname === '/api/files/secure-preview-save');
    return request.origin === origin && frame.origin === origin && trustedPage && allowedOperation;
  } catch {
    return false;
  }
}

/** Never forward a previously supplied credential across a redirect or untrusted request. */
export function preparePreviewHeaders(headers: Record<string, string>, trusted: boolean, credential: string, bodyDigest?: string): Record<string, string> {
  const result = Object.fromEntries(Object.entries(headers).filter(([key]) => ![PREVIEW_AUTH_HEADER, PREVIEW_BODY_DIGEST_HEADER].includes(key.toLowerCase())));
  if (trusted) {
    result[PREVIEW_AUTH_HEADER] = credential;
    if (bodyDigest && /^[0-9a-f]{64}$/.test(bodyDigest)) result[PREVIEW_BODY_DIGEST_HEADER] = bodyDigest;
  }
  return result;
}

/** Missing or malformed configuration always denies access. */
export function verifyPreviewCredential(configured: string | undefined, provided: string | undefined): boolean {
  if (!configured || !provided || !/^[0-9a-f]{64}$/i.test(configured) || !/^[0-9a-f]{64}$/i.test(provided)) return false;
  return timingSafeEqual(Buffer.from(configured, 'hex'), Buffer.from(provided, 'hex'));
}

/** Consume a shared dev-launcher token, or create a fresh packaged-app token. */
export function consumeDesktopPreviewCredential(env: Record<string, string | undefined>, packaged: boolean, generate: () => string): string {
  const value = env.ZERONE_PREVIEW_REQUEST_CREDENTIAL;
  delete env.ZERONE_PREVIEW_REQUEST_CREDENTIAL;
  return !packaged && value && verifyPreviewCredential(value, value) ? value : generate();
}
