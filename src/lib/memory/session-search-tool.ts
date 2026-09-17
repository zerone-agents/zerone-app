import { defineTool } from '@zerone-agent/agent-sdk';
import type { FileMemoryProvider } from './file-provider';

export function createSessionSearchTool(provider: FileMemoryProvider, options?: { deferred?: boolean }) {
  const tool = defineTool({
    name: 'SessionSearch',
    description: `搜索或浏览历史会话记录。
操作类型：
  search        — 全文搜索消息（BM25 相关性排序），需提供 query。
  list_sessions — 列出最近的会话，按时间倒序。支持 date_from/date_to 按日期范围过滤（格式：YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss）。
  get_messages  — 获取指定会话的消息，可按日期范围过滤。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'list_sessions', 'get_messages'] },
        query: { type: 'string' },
        session_id: { type: 'string' },
        date_from: { type: 'string' },
        date_to: { type: 'string' },
        limit: { type: 'number' },
        offset: { type: 'number' },
      },
      required: ['action'],
    },
    isReadOnly: true,
    isConcurrencySafe: true,
    async call(input) {
      switch (input.action) {
        case 'search': {
          if (!input.query || typeof input.query !== 'string' || !input.query.trim()) {
            return '请提供搜索关键词。';
          }
          const results = await provider.search(input.query, {
            limit: input.limit ?? 10,
            offset: input.offset ?? 0,
            dateFrom: input.date_from,
            dateTo: input.date_to,
          });
          if (results.length === 0) return '未找到匹配的消息。';
          return results
            .map(r => `[${r.createdAt}] ${r.role}: ${r.content}`)
            .join('\n---\n');
        }
        case 'list_sessions': {
          const sessions = await provider.listSessions({
            dateFrom: input.date_from,
            dateTo: input.date_to,
            limit: input.limit ?? 10,
            offset: input.offset ?? 0,
          });
          if (sessions.length === 0) return '暂无会话记录。';
          return sessions
            .map(s => `[${s.createdAt}] ${s.title || '(无标题)'} (${s.messageCount} 条消息) [id: ${s.id}]`)
            .join('\n');
        }
        case 'get_messages': {
          if (!input.session_id) return '请提供会话 ID（session_id）。';
          const messages = await provider.getMessages(input.session_id, {
            dateFrom: input.date_from,
            dateTo: input.date_to,
            limit: input.limit ?? 50,
          });
          if (messages.length === 0) return '该会话中未找到消息。';
          return messages
            .map(m => `[${m.createdAt}] ${m.role}: ${m.content}`)
            .join('\n---\n');
        }
        default:
          return `未知操作：${input.action}`;
      }
    },
  });

  return {
    ...tool,
    shortDescription: 'Search and browse previous conversation history',
    deferred: options?.deferred ?? true,
  };
}
