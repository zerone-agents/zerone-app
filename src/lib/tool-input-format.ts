const SKIP_KEYS = new Set(['description']);

function metaTable(meta: [string, unknown][]): string {
  if (meta.length === 0) return '';
  const fmt = (v: unknown) => v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v);
  return `| Key | Value |\n| --- | ----- |\n${meta.map(([k, v]) => `| ${k} | \`${fmt(v)}\` |`).join('\n')}`;
}

export function buildToolInputMarkdown(input: Record<string, unknown>): string {
  const entries = Object.entries(input).filter(([k]) => !SKIP_KEYS.has(k));
  if (entries.length === 0) return '';

  const hasOldString = 'old_string' in input && typeof input.old_string === 'string';
  const hasNewString = 'new_string' in input && typeof input.new_string === 'string';
  const hasContent = 'content' in input && typeof input.content === 'string';

  const parts: string[] = [];

  if (hasOldString || hasNewString) {
    const diffKeys = new Set(['old_string', 'new_string']);
    const meta = entries.filter(([k]) => !diffKeys.has(k));
    const table = metaTable(meta);
    if (table) parts.push(table);
    const oldLines = hasOldString ? (input.old_string as string).split('\n') : [];
    const newLines = hasNewString ? (input.new_string as string).split('\n') : [];
    const diffCode = [
      ...oldLines.map(l => `- ${l}`),
      ...newLines.map(l => `+ ${l}`),
    ].join('\n');
    parts.push(`\`\`\`diff\n${diffCode}\n\`\`\``);
  } else if (hasContent) {
    const contentKeys = new Set(['content']);
    const meta = entries.filter(([k]) => !contentKeys.has(k));
    const table = metaTable(meta);
    if (table) parts.push(table);
    const filePath = meta.find(([k]) => k === 'file_path')?.[1];
    const lang = typeof filePath === 'string'
      ? (filePath.split('.').pop() || 'text')
      : 'text';
    parts.push(`\`\`\`${lang}\n${input.content}\n\`\`\``);
  } else if (entries.some(([k]) => k === 'command')) {
    const meta = entries.filter(([k]) => k !== 'command');
    const table = metaTable(meta);
    if (table) parts.push(table);
    parts.push(`\`\`\`bash\n${String(entries.find(([k]) => k === 'command')![1])}\n\`\`\``);
  } else {
    const table = metaTable(entries);
    if (table) parts.push(table);
  }

  return parts.join('\n\n');
}
