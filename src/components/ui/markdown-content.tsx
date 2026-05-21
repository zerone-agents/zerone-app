'use client';

import type { ComponentProps } from 'react';
import { Streamdown } from 'streamdown';
import { cjk } from '@streamdown/cjk';
import { createMathPlugin } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';
import { safeRehypePlugins } from '@/lib/streamdown-helpers';
import { safeCode } from '@/lib/streamdown-code';
import { extractFrontmatter, FrontmatterTable } from '@/lib/frontmatter-render';
import { cn } from '@/lib/utils';

const fullPlugins = { cjk, code: safeCode, math: createMathPlugin({ singleDollarTextMath: true }), mermaid };
const simplePlugins = { cjk, code: safeCode };

function normalizeListBlankLines(md: string): string {
  const parts = md.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, i) => (i % 2 === 0 ? part.replace(/\n{2,}(?=\d+\.)/g, '\n') : part))
    .join('');
}

const BASE_CLASS = '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-3 [&_ol]:pl-3 [&_p]:mb-4 [&_li_p]:mb-0';

type StreamdownProps = ComponentProps<typeof Streamdown>;

export interface MarkdownContentProps extends Omit<StreamdownProps, 'plugins' | 'rehypePlugins'> {
  variant?: 'full' | 'simple';
}

export function MarkdownContent({
  children,
  variant = 'full',
  className,
  components,
  ...rest
}: MarkdownContentProps) {
  const plugins = variant === 'full' ? fullPlugins : simplePlugins;
  const raw = typeof children === 'string' ? children : '';
  const content = normalizeListBlankLines(raw);
  const frontmatter = extractFrontmatter(content);

  return (
    <>
      {frontmatter && <FrontmatterTable pairs={frontmatter.pairs} />}
      <Streamdown
        className={cn(BASE_CLASS, className)}
        plugins={plugins}
        rehypePlugins={[...safeRehypePlugins]}
        components={components}
        {...rest}
      >
        {frontmatter ? frontmatter.body : content}
      </Streamdown>
    </>
  );
}
