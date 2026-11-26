import { isTrustedPreviewRequest, preparePreviewHeaders } from '../src/lib/preview-window-auth';
import { createPreviewRequestProof, PreviewUploadDigests } from '../src/lib/preview-request-proof';

/** Installs the same request boundary for the main and standalone preview windows. */
export function installPreviewRequestInterceptor(
  webRequest: Electron.WebRequest,
  options: { port: () => number | null; authenticated: () => boolean; trustedWindowIds: () => number[]; credential: string },
): void {
  const uploadDigests = new PreviewUploadDigests();
  const isTrusted = (details: Electron.OnBeforeRequestListenerDetails | Electron.OnBeforeSendHeadersListenerDetails) => {
    const frame = details.frame;
    const mainFrame = details.webContents?.mainFrame;
    const port = options.port();
    return !!port && isTrustedPreviewRequest({
      requestUrl: details.url,
      method: details.method,
      frameUrl: frame?.url ?? '',
      requestWebContentsId: details.webContentsId,
      trustedWebContentsIds: options.trustedWindowIds(),
      isMainFrame: !!frame && !!mainFrame && frame.processId === mainFrame.processId && frame.routingId === mainFrame.routingId,
      authenticated: options.authenticated(),
      port,
    });
  };
  webRequest.onBeforeRequest((details, callback) => {
    if (details.method === 'POST' && details.webContentsId !== undefined && isTrusted(details)) {
      uploadDigests.record(details.id, details.url, details.webContentsId, details.uploadData);
    }
    callback({});
  });
  webRequest.onBeforeSendHeaders((details, callback) => {
    const trustedRequest = isTrusted(details);
    const recordedDigest = details.method === 'POST' ? uploadDigests.take(details.id, details.url, details.webContentsId, details.uploadData) : undefined;
    const bodyDigest = trustedRequest ? recordedDigest : undefined;
    const trusted = trustedRequest && (details.method !== 'POST' || !!bodyDigest);
    const proof = trusted ? createPreviewRequestProof(options.credential, details.method, details.url, Date.now(), bodyDigest) : '';
    callback({ requestHeaders: preparePreviewHeaders(details.requestHeaders, trusted, proof, bodyDigest) });
  });
}
