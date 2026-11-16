'use client';

import type { FrontmatterPair } from './frontmatter';
export { extractFrontmatter } from './frontmatter';
export type { FrontmatterPair } from './frontmatter';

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
