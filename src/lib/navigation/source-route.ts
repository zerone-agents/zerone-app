function resolveUrl(url: string, currentUrl: string): string {
  return new URL(url, currentUrl).href;
}

function normalizePathname(pathname: string): string {
  if (pathname === '/') return '/';
  return pathname.replace(/\/+$/, '');
}

/** Stable same-route identity that ignores search and hash differences. */
export function navigationSourceRouteKey(url: string, currentUrl: string): string {
  const resolved = new URL(resolveUrl(url, currentUrl));
  return `${resolved.origin}${normalizePathname(resolved.pathname)}`;
}
