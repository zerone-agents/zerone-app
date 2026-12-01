import { parseDBDate } from '@/lib/utils';
import type { Message, StreamingBlock } from '@/types';

export function resolveOutputTime(value: string | number | undefined): number | undefined {
  if (typeof value === 'number') return value;
  if (!value) return undefined;
  return parseDBDate(value).getTime();
}

export function formatOutputDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

export function splitCompletedAssistantBlocks(blocks: StreamingBlock[]): {
  details: StreamingBlock[];
  finalText?: StreamingBlock;
} {
  const finalTextIndex = blocks.findLastIndex((block) => block.type === 'text' && block.content.trim().length > 0);
  if (finalTextIndex < 0) return { details: blocks };
  return {
    details: blocks.filter((_, index) => index !== finalTextIndex),
    finalText: blocks[finalTextIndex],
  };
}

export function getAssistantTextForCopy(
  blocks: StreamingBlock[],
  workProcessBlocksEnabled: boolean,
): string {
  if (workProcessBlocksEnabled) {
    return splitCompletedAssistantBlocks(blocks).finalText?.content.trim() ?? '';
  }
  return blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.content.trim())
    .join('\n');
}

/** Committed SDK history is identified by its source versions, not legacy rowids. */
export function canShowAssistantActions(
  message: Pick<Message, 'id' | 'role' | 'sources'>,
  sessionId: string | undefined,
): boolean {
  return message.role === 'assistant' && !!message.id && !!sessionId && !!message.sources?.length;
}

export function canRollbackMessage(message: Pick<Message, 'role' | 'sources'>, isStreaming: boolean): boolean {
  return message.role === 'user' && !!message.sources?.length && !isStreaming;
}
export function completedOutputDuration(durationMs: number | undefined): string | undefined {
  return durationMs === undefined ? undefined : formatOutputDuration(durationMs);
}
