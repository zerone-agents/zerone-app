import { session } from 'electron';
import { parseBrowserUrl } from '../src/lib/workspace/browser-url';

function isPortAllowed(url: URL, protectedPorts: readonly number[]): boolean {
  // A hostname can resolve to loopback even after navigation. Reserve the app's
  // ports on every host, including aliases, without DNS lookups on the hot path.
  const port = url.port ? Number(url.port) : url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80;
  return port !== 0 && !protectedPorts.includes(port);
}

export function isBrowserNavigationAllowed(input: string, protectedPorts: readonly number[]): boolean {
  const url = parseBrowserUrl(input);
  return !!url && isPortAllowed(url, protectedPorts);
}

export function isBrowserRequestAllowed(
  { url, resourceType }: Pick<Electron.OnBeforeRequestListenerDetails, 'url' | 'resourceType'>,
  protectedPorts: readonly number[],
): boolean {
  if (resourceType === 'mainFrame') return isBrowserNavigationAllowed(url, protectedPorts);
  // Chromium may load inline assets, blank frames or workers from the page.
  if (url.startsWith('blob:') || url.startsWith('data:') || url === 'about:blank') return true;
  try {
    const request = new URL(url);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(request.protocol)) return false;
    return !request.username && !request.password && isPortAllowed(request, protectedPorts);
  } catch {
    return false;
  }
}

function blockDownload(event: Electron.Event) {
  event.preventDefault();
}

export function createBrowserSession(id: string, protectedPorts: () => readonly number[]): Electron.Session {
  // A fixed non-persistent prefix keeps the guest separate from the host's
  // default session, preload credentials and preview request interceptor.
  const guest = session.fromPartition(`workspace-browser:${id}`);
  guest.setPermissionCheckHandler(() => false);
  guest.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  guest.setDevicePermissionHandler(() => false);
  guest.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  guest.off('will-download', blockDownload);
  guest.on('will-download', blockDownload);
  // Check the session, not a webContents ID. Requests from workers may not
  // have a frame or an associated webContents.
  guest.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isBrowserRequestAllowed(details, protectedPorts()) });
  });
  return guest;
}
