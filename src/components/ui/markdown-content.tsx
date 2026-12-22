'use client';

import type { ComponentProps } from 'react';
import { Markdown } from '@lobehub/ui';
import { extractFrontmatter, FrontmatterTable } from '@/lib/frontmatter-render';
import { cn } from '@/lib/utils';
import { OfficialMermaid } from './official-mermaid';

function normalizeListBlankLines(md: string): string {
  const parts = md.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, i) => (i % 2 === 0 ? part.replace(/\n{2,}(?=\d+\.)/g, '\n') : part))
    .join('');
}

function normalizeShieldsBadgeLines(md: string): string {
  const parts = md.split(/(```[\s\S]*?```)/g);
  const badge = String.raw`\[!\[[^\]]*\]\(https:\/\/img\.shields\.io\/[^)]+\)\]\([^)]*\)`;
  const consecutiveBadges = new RegExp(`(${badge})\\r?\\n(?=${badge})`, 'g');
  return parts
    .map((part, i) => (i % 2 === 0 ? part.replace(consecutiveBadges, '$1 ') : part))
    .join('');
}

const HTML_TAG_RE = /<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;
const HTML_EVENT_HANDLER_ATTR_RE = /\s+on[a-z][\w:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gi;
const KNOWN_HTML = new Set([
  'a', 'abbr', 'b', 'br', 'code', 'del', 'details', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 's', 'samp', 'small', 'span',
  'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
]);

function escapeHtmlTags(md: string, escapeAll: boolean): string {
  const segments = md.split(/(```[\s\S]*?```|`[^`]+`)/g);
  return segments.map((seg, i) => {
    if (i % 2 === 1) return seg;
    return seg.replace(HTML_TAG_RE, (match, tag) => {
      // React event props must be functions. Markdown HTML attributes such as
      // `onClick="..."` are strings, so never pass them to the renderer.
      const safeMatch = match.replace(HTML_EVENT_HANDLER_ATTR_RE, '');
      return escapeAll || !KNOWN_HTML.has(tag.toLowerCase())
        ? safeMatch.replace(/</g, '&lt;').replace(/>/g, '&gt;')
        : safeMatch;
    });
  }).join('');
}

const BASE_CLASS = '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ul]:pl-3 [&_ol]:pl-3 [&_p]:mb-4 [&_li_p]:mb-0 [&_:not(pre)>code]:[--ant-color-fill-secondary:var(--inline-code-background)]';

export interface MarkdownContentProps {
  variant?: 'full' | 'simple';
  animated?: boolean;
  streamSmoothingPreset?: 'realtime' | 'balanced' | 'silky';
  className?: string;
  components?: ComponentProps<typeof Markdown>['components'];
  componentProps?: ComponentProps<typeof Markdown>['componentProps'];
  children: string;
}

export function MarkdownContent({
  children,
  variant = 'full',
  animated,
  streamSmoothingPreset,
  className,
  components,
  componentProps,
}: MarkdownContentProps) {
  const isSimple = variant === 'simple';
  const raw = typeof children === 'string' ? children : '';
  const content = normalizeShieldsBadgeLines(normalizeListBlankLines(raw));
  const frontmatter = extractFrontmatter(content);
  const body = frontmatter ? frontmatter.body : content;
  const safeBody = escapeHtmlTags(body, isSimple);

  return (
    <>
      {frontmatter && <FrontmatterTable pairs={frontmatter.pairs} />}
      <Markdown
        className={cn(BASE_CLASS, className)}
        variant="chat"
        enableStream={!isSimple}
        animated={animated}
        streamAnimationGranularity="word"
        streamSmoothingPreset={streamSmoothingPreset}
        enableLatex={variant === 'full'}
        enableMermaid={variant === 'full'}
        componentProps={{
          ...componentProps,
          ...(variant === 'full' ? {
            mermaid: {
              ...componentProps?.mermaid,
              bodyRender: ({ content, originalNode }) => (
                <OfficialMermaid fallback={originalNode} source={content} />
              ),
            },
          } : {}),
        }}
        fullFeaturedCodeBlock
        allowHtml={!isSimple}
        components={components}
      >
        {safeBody}
      </Markdown>
    </>
  );
}
