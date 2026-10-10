import type { HistoryPage, HistoryQuery, MessageRecord, SessionStore } from '@zerone-agent/agent-sdk/store';
import type { HistoryItem } from './types';
import { createHash } from 'node:crypto';

/** Keep SDK version-bound cursor semantics intact at the public history seam. */
export function readHistoryPage(store: SessionStore, sessionId: string, query: HistoryQuery & { branchId: string }): Promise<HistoryPage> {
  const { branchId, ...options } = query;
  return store.loadHistory(sessionId, branchId, options);
}

/** A display group is never itself an editable SDK message. */
export function projectHistory(sessionId: string, branchId: string, records: MessageRecord[]): HistoryItem[] {
  const items: HistoryItem[] = [];
  let assistantGroup: HistoryItem | undefined;
  for (const record of records) {
    const source = { sessionId, branchId, messageId: record.messageId, recordId: record.recordId };
    const content = structuredClone(record.message.content);
    const toolResult = record.message.role === 'user' && Array.isArray(content) && content.length > 0 && content.every(block => block.type === 'tool_result');
    if (record.kind !== 'summary' && assistantGroup && (record.message.role === 'assistant' || toolResult)) {
      assistantGroup.sources.push(source);
      assistantGroup.blocks.push(content);
      continue;
    }
    const item: HistoryItem = { id: `${branchId}:${record.recordId}`, sources: [source], kind: record.kind === 'summary' ? 'compact' : 'message', blocks: [content] };
    items.push(item);
    assistantGroup = record.kind !== 'summary' && record.message.role === 'assistant' ? item : undefined;
  }
  return items.map(item=>item.sources.length===1?item:{...item,id:`group:${createHash('sha256').update(JSON.stringify(item.sources)).digest('hex')}`});
}
