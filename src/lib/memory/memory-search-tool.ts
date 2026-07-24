import { defineTool } from '@zerone-agent/open-agent-sdk';
import type { FileMemoryProvider } from './file-provider';

export function createMemorySearchTool(provider: FileMemoryProvider) {
  return defineTool({
    name: 'MemorySearch',
    description: '显式检索当前可访问 scope 中的活跃或归档记忆。归档记忆不会自动进入提示词，只有调用本工具后才可作为当前推理上下文使用。',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'number' } },
      required: ['query'],
    },
    isReadOnly: true,
    isConcurrencySafe: true,
    async call(input) {
      const records = provider.searchMemory(input.query, input.limit ?? 10);
      if (!records.length) return '未找到匹配的记忆。';
      return records.map((record) => `[id=${record.id} revision=${record.revision} scope=${record.scope} status=${record.status}] ${record.content}`).join('\n---\n');
    },
  });
}
