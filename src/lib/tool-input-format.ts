const SKIP_KEYS = new Set(['description']);

export interface ToolInputMarkdownOptions {
  /** Task cards need to show their human-readable description in the parameter list. */
  includeDescription?: boolean;
}

function escapeMarkdownFences(text: string): string {
  return text.replace(/```/g, '\\`\\`\\`');
}

function metaTable(meta: [string, unknown][]): string {
  if (meta.length === 0) return '';
  const fmt = (v: unknown) => {
    if (v !== null && typeof v === 'object') return JSON.stringify(v);
    const s = String(v);
    if (s.includes('\n')) return `\`\`\`text\n${s}\n\`\`\``;
    return s;
  };
  return `| Key | Value |\n| --- | ----- |\n${meta.map(([k, v]) => `| ${k} | ${fmt(v)} |`).join('\n')}`;
}

export function buildToolInputMarkdown(input: unknown, options: ToolInputMarkdownOptions = {}): string {
  if (typeof input === 'string') {
    return input ? `\`\`\`text\n${escapeMarkdownFences(input)}\n\`\`\`` : '';
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';

  const entries = Object.entries(input).filter(([k]) => options.includeDescription || !SKIP_KEYS.has(k));
  if (entries.length === 0) return '';

  const hasOldString = 'old_string' in input && typeof input.old_string === 'string';
  const hasNewString = 'new_string' in input && typeof input.new_string === 'string';
  const hasContent = 'content' in input && typeof input.content === 'string';
  const hasPrompt = 'prompt' in input && typeof input.prompt === 'string';
  const hasCommand = 'command' in input && typeof input.command === 'string';

  const parts: string[] = [];

  if (hasOldString || hasNewString) {
    const replacementKeys = new Set(['old_string', 'new_string']);
    const meta = entries.filter(([k]) => !replacementKeys.has(k));
    const table = metaTable(meta);
    if (table) parts.push(table);
    const filePath = meta.find(([k]) => k === 'file_path')?.[1];
    const lang = typeof filePath === 'string'
      ? (filePath.split('.').pop() || 'text')
      : 'text';
    if (hasOldString) {
      parts.push(`**old_string**\n\`\`\`${lang}\n${escapeMarkdownFences(input.old_string as string)}\n\`\`\``);
    }
    if (hasNewString) {
      parts.push(`**new_string**\n\`\`\`${lang}\n${escapeMarkdownFences(input.new_string as string)}\n\`\`\``);
    }
  } else if (hasContent) {
    const contentKeys = new Set(['content']);
    const meta = entries.filter(([k]) => !contentKeys.has(k));
    const table = metaTable(meta);
    if (table) parts.push(table);
    const filePath = meta.find(([k]) => k === 'file_path')?.[1];
    const lang = typeof filePath === 'string'
      ? (filePath.split('.').pop() || 'text')
      : 'text';
    parts.push(`\`\`\`${lang}\n${escapeMarkdownFences(input.content as string)}\n\`\`\``);
  } else if (hasPrompt) {
    const promptKeys = new Set(['prompt']);
    const meta = entries.filter(([k]) => !promptKeys.has(k));
    const table = metaTable(meta);
    if (table) parts.push(table);
    parts.push(`\`\`\`text\n${escapeMarkdownFences(input.prompt as string)}\n\`\`\``);
  } else if (hasCommand) {
    const commandKeys = new Set(['command']);
    const meta = entries.filter(([k]) => !commandKeys.has(k));
    const table = metaTable(meta);
    if (table) parts.push(table);
    parts.push(`\`\`\`bash\n${escapeMarkdownFences(input.command as string)}\n\`\`\``);
  } else {
    const table = metaTable(entries);
    if (table) parts.push(table);
  }

  return parts.join('\n\n');
}
