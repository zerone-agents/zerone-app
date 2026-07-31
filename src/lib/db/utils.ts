import crypto from 'crypto';
import type { ChatSession } from '@/types';

export function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')
    .replace(/--+/g, '-');
}

export function generateProviderId(data: {
  name?: string;
  preset_key?: string;
  is_builtin?: boolean | number;
}): string {
  if (data.is_builtin && data.preset_key) {
    return data.preset_key;
  }

  if (data.preset_key) {
    const suffix = crypto.randomBytes(2).toString('hex');
    return `${data.preset_key}-${suffix}`;
  }

  const base = slugify(data.name || 'custom');
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${base}-${suffix}`;
}

export function parseSession(row: Record<string, unknown>): ChatSession {
  const s = { ...row } as unknown as ChatSession;
  s.model_selection_id = typeof row.model_selection_id === 'string' ? row.model_selection_id : '';
  s.effort = typeof row.effort === 'string' ? row.effort : '';
  if (typeof s.is_user_bound === 'number') {
    s.is_user_bound = s.is_user_bound === 1;
  }
  if (typeof s.pinned === 'number') {
    s.pinned = s.pinned === 1;
  }
  return s;
}

export function extractCleanText(content: string): string {
  if (content.startsWith('[')) {
    try {
      const blocks = JSON.parse(content);
      return blocks
        .filter((b: { type: string }) => b.type === 'text')
        .map((b: { text?: string }) => b.text ?? '')
        .join(' ')
        .trim();
    } catch { /* parse failure → fall through to raw content */ }
  }
  return content
    .replace(/^<!--files:[\s\S]*?-->\s*/, '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^```[^\n]*\n?/gm, '')
    .replace(/^```\s*$/gm, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^[\t ]{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
