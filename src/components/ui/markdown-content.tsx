'use client';

import type { ComponentProps } from 'react';
import { Markdown } from '@lobehub/ui';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { extractFrontmatter, FrontmatterTable } from '@/lib/frontmatter-render';
import { cn } from '@/lib/utils';

const rehypePlugins: import('unified').PluggableList = [rehypeRaw, [rehypeSanitize, {}]];

function normalizeListBlankLines(md: string): string {
  const parts = md.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, i) => (i % 2 === 0 ? part.replace(/\n{2,}(?=\d+\.)/g, '\n') : part))
    .join('');
}

const BASE_CLASS = '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-3 [&_ol]:pl-3 [&_p]:mb-4 [&_li_p]:mb-0';

export interface MarkdownContentProps {
  variant?: 'full' | 'simple';
  animated?: boolean;
  streamSmoothingPreset?: 'realtime' | 'balanced' | 'silky';
  className?: string;
  components?: ComponentProps<typeof Markdown>['components'];
  children: string;
}

export function MarkdownContent({
  children,
  variant = 'full',
  animated,
  streamSmoothingPreset,
  className,
  components,
}: MarkdownContentProps) {
  const raw = typeof children === 'string' ? children : '';
  const content = normalizeListBlankLines(raw);
  const frontmatter = extractFrontmatter(content);

  return (
    <>
      {frontmatter && <FrontmatterTable pairs={frontmatter.pairs} />}
      <Markdown
        className={cn(BASE_CLASS, className)}
        variant="chat"
        enableStream
        animated={animated}
        streamSmoothingPreset={streamSmoothingPreset}
        enableLatex={variant === 'full'}
        enableMermaid={variant === 'full'}
        fullFeaturedCodeBlock
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {frontmatter ? frontmatter.body : content}
      </Markdown>
    </>
  );
}
