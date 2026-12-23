export const MAX_BROWSER_URL_LENGTH = 8192;

// Do not let the URL constructor repair incomplete schemes, extra slashes or
// credentials. The main process accepts only explicit, bounded HTTP(S) URLs.
export function parseBrowserUrl(input: string): URL | null {
  if (typeof input !== 'string' || input.length > MAX_BROWSER_URL_LENGTH || /[\p{Cc}\\]/u.test(input)) return null;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(input)?.[1];
  if (!authority || authority.includes('@') || authority.endsWith(':')) return null;
  try {
    const url = new URL(input);
    if (url.href.length > MAX_BROWSER_URL_LENGTH || url.port === '0') return null;
    if (url.hostname.startsWith('.') || url.hostname.includes('..')) return null;
    return url;
  } catch {
    return null;
  }
}

/** Address bar input is never sent to a search provider. */
export function normalizeBrowserUrl(input: string): string | null {
  if (typeof input !== 'string' || input.length > MAX_BROWSER_URL_LENGTH) return null;
  const value = input.trim();
  if (/^https?:\/\//i.test(value)) return parseBrowserUrl(value)?.href ?? null;

  const url = parseBrowserUrl(`https://${value}`);
  if (!url) return null;
  const host = url.hostname.replace(/\.$/, '');
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]'
    || host === '0.0.0.0' || /^127\.\d+\.\d+\.\d+$/.test(host);
  // Bare numbers are otherwise interpreted by URL as short IPv4 addresses.
  if (/^(?:\d+|0x[\da-f]+)(?=[:/?#]|$)/i.test(value)) return null;
  if (!local && !host.startsWith('[') && !host.includes('.')) return null;
  // Parse with the intended scheme so an explicit localhost:443 keeps its port.
  return local ? parseBrowserUrl(`http://${value}`)?.href ?? null : url.href;
}
