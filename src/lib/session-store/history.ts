import type { HistoryPage, HistoryQuery, MessageRecord, SessionStore } from '@zerone-agent/agent-sdk/store';
import type { HistoryItem } from './types';
import { createHash } from 'node:crypto';

/** SDK event time and storage commit time differ when a turn is batched. */
function displayTimestamp(record: MessageRecord): string {
  const timestamp = record.message.timestamp;
  const time = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : record.createdAt;
}

/** Presentation copies only: SDK logs and model context keep their own order. */
export function orderHistoryForDisplay(records: MessageRecord[]): MessageRecord[] {
  return records.map(record => ({ ...record, createdAt: displayTimestamp(record) }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Latest message versions retain their original history position and timestamp. */
export function foldEffectiveHistory(records: MessageRecord[], effectiveIds: string[]): MessageRecord[] {
  const map = new Map(records.map(record => [record.recordId, record]));
  const effective = new Map(effectiveIds.map(id => {
    const record = map.get(id);
    if (!record) throw new Error(`Effective history record missing: ${id}`);
    return [record.messageId, record];
  }));
  const seen = new Set<string>();
  return records.flatMap(record => {
    if (record.kind === 'summary') return [{ ...record, createdAt: displayTimestamp(record) }];
    if (seen.has(record.messageId)) return [];
    seen.add(record.messageId);
    const latest = effective.get(record.messageId);
    return latest ? [{ ...latest, createdAt: displayTimestamp(record) }] : [];
  }).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Keep SDK version-bound cursor semantics intact at the public history seam. */
export function readHistoryPage(store: SessionStore, sessionId: string, query: HistoryQuery & { branchId: string }): Promise<HistoryPage> {
  const { branchId, ...options } = query;
  return store.loadHistory(sessionId, branchId, options);
}

/** A display group is never itself an editable SDK message. */
export function projectHistory(sessionId: string, branchId: string, records: MessageRecord[], inlineSummaryIds: ReadonlySet<string> = new Set()): HistoryItem[] {
  const items: HistoryItem[] = [];
  let assistantGroup: HistoryItem | undefined;
  for (const record of records) {
    const source = { sessionId, branchId, messageId: record.messageId, recordId: record.recordId };
    const content = structuredClone(record.message.content);
    const inlineSummary = record.kind === 'summary' && inlineSummaryIds.has(record.recordId);
    const toolResult = record.message.role === 'user' && Array.isArray(content) && content.length > 0 && content.every(block => block.type === 'tool_result');
    if (assistantGroup && (inlineSummary || (record.kind !== 'summary' && (record.message.role === 'assistant' || toolResult)))) {
      assistantGroup.sources.push(source);
      assistantGroup.blocks.push(content);
      continue;
    }
    const item: HistoryItem = { id: `${branchId}:${record.recordId}`, sources: [source], kind: record.kind === 'summary' && !inlineSummary ? 'compact' : 'message', blocks: [content] };
    items.push(item);
    assistantGroup = inlineSummary || (record.kind !== 'summary' && record.message.role === 'assistant') ? item : undefined;
  }
  return items.map(item=>item.sources.length===1?item:{...item,id:`group:${createHash('sha256').update(JSON.stringify(item.sources)).digest('hex')}`});
}
