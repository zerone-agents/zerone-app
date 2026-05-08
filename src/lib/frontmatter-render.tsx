'use client';

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export interface FrontmatterPair {
  key: string;
  value: string;
}

export function extractFrontmatter(content: string): { pairs: FrontmatterPair[]; body: string } | null {
  const match = content.match(FRONTMATTER_RE);
  if (!match) return null;

  const yaml = match[1];
  const pairs: FrontmatterPair[] = [];

  for (const line of yaml.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) continue;

    const key = trimmed.slice(0, colonIndex).trim();
    const val = trimmed.slice(colonIndex + 1).trim();
    if (!key) continue;

    pairs.push({ key, value: val });
  }

  if (pairs.length === 0) return null;

  return { pairs, body: content.slice(match[0].length) };
}

export function FrontmatterTable({ pairs }: { pairs: FrontmatterPair[] }) {
  return (
    <div className="mt-3 mb-7 rounded-sm border border-border text-sm">
      <table className="w-full">
        <tbody>
          {pairs.map(({ key, value }, index) => (
            <tr key={`${index}-${key}`} className="border-b border-border last:border-0">
              <td className="py-1.5 pl-3 pr-4 font-bold text-foreground whitespace-nowrap align-top">{key}</td>
              <td className="py-1.5 pl-3 pr-3">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
