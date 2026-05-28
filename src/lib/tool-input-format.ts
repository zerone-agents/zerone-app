const SKIP_KEYS = new Set(['description']);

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
    parts.push(...meta.map(([k, v]) => `**${k}:** \`${String(v)}\``));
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
    parts.push(...meta.map(([k, v]) => `**${k}:** \`${String(v)}\``));
    const filePath = meta.find(([k]) => k === 'file_path')?.[1];
    const lang = typeof filePath === 'string'
      ? (filePath.split('.').pop() || 'text')
      : 'text';
    parts.push(`\`\`\`${lang}\n${input.content}\n\`\`\``);
  } else if (entries.length === 1 && entries[0][0] === 'command') {
    parts.push(`\`\`\`bash\n${String(entries[0][1])}\n\`\`\``);
  } else {
    parts.push(...entries.map(([k, v]) => `**${k}:** \`${String(v)}\``));
  }

  return parts.join('\n\n');
}
