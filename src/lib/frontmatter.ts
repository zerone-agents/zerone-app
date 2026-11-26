const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export interface FrontmatterPair { key: string; value: string }

export function extractFrontmatter(content: string): { pairs: FrontmatterPair[]; body: string } | null {
  const match = content.match(FRONTMATTER_RE);
  if (!match) return null;
  const pairs: FrontmatterPair[] = [];
  for (const line of match[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon === -1) continue;
    const key = trimmed.slice(0, colon).trim();
    if (key) pairs.push({ key, value: trimmed.slice(colon + 1).trim() });
  }
  return pairs.length ? { pairs, body: content.slice(match[0].length) } : null;
}
