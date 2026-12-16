export function resolveNavigationUrl(url: string, currentUrl: string): string {
  return new URL(url, currentUrl).href;
}

export function normalizeNavigationPathname(pathname: string): string {
  if (pathname === '/') return '/';
  return pathname.replace(/\/+$/, '');
}

export function normalizeNavigationSearch(search: string): string {
  const params = new URLSearchParams(search);
  params.sort();
  return params.toString();
}

export function navigationUrlKey(url: string, currentUrl: string): string {
  const resolved = new URL(resolveNavigationUrl(url, currentUrl));
  return `${resolved.origin}${normalizeNavigationPathname(resolved.pathname)}?${normalizeNavigationSearch(resolved.search)}`;
}

/** Stable same-route identity that ignores search and hash differences. */
export function navigationSourceRouteKey(url: string, currentUrl: string): string {
  const resolved = new URL(resolveNavigationUrl(url, currentUrl));
  return `${resolved.origin}${normalizeNavigationPathname(resolved.pathname)}`;
}