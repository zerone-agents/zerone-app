const SKIP_KEYS = new Set(['description']);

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

export function buildToolInputMarkdown(input: Record<string, unknown>): string {
  const entries = Object.entries(input).filter(([k]) => !SKIP_KEYS.has(k));
  if (entries.length === 0) return '';

  const hasOldString = 'old_string' in input && typeof input.old_string === 'string';
  const hasNewString = 'new_string' in input && typeof input.new_string === 'string';
  const hasContent = 'content' in input && typeof input.content === 'string';
  const hasPrompt = 'prompt' in input && typeof input.prompt === 'string';
  const hasCommand = 'command' in input && typeof input.command === 'string';

  const parts: string[] = [];

  if (hasOldString || hasNewString) {
    const table = metaTable(entries);
    if (table) parts.push(table);
  } else if (hasContent) {
    const contentKeys = new Set(['content']);
    const meta = entries.filter(([k]) => !contentKeys.has(k));
    const table = metaTable(meta);
    if (table) parts.push(table);
    const filePath = meta.find(([k]) => k === 'file_path')?.[1];
    let lang = typeof filePath === 'string'
      ? (filePath.split('.').pop() || 'text')
      : 'text';
    // Markdown 文件内容本身包含 markdown 语法（如内层代码块），若用 `md` 高亮会导致
    // 外层 ` ```md ` 被内容中的 ` ```bash ` 等提前结束，因此降级为纯文本显示。
    if (lang === 'md' || lang === 'markdown' || lang === 'mdx') {
      lang = 'text';
    }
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
