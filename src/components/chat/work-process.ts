import type { StreamingBlock } from '@/types';

export type WorkProcessEntry =
  | { kind: 'process'; id: string; blocks: StreamingBlock[] }
  | { kind: 'block'; block: StreamingBlock };

const isProcessBlock = (block: StreamingBlock) =>
  block.type === 'reasoning' || block.type === 'tool_use';

const isStandaloneTaskBlock = (block: StreamingBlock) =>
  block.type === 'tool_use' && ['task', 'multitask'].includes(block.toolName?.toLowerCase() ?? '');

export type WorkProcessSummary = 'editedFiles' | 'readFiles' | 'ranCommands' | 'loadedSkill' | 'accessedWeb' | 'memoryRecords' | 'updatedProgress' | 'calledTools';
export type WorkProcessIconKind = 'edit' | 'command' | 'read' | 'skill' | 'web' | 'tool';

export function formatLiveWorkStatus(status: string): string {
  return `${status.replace(/[.…]+$/u, '')}...`;
}

export function hasWorkProcessToolCalls(blocks: StreamingBlock[]): boolean {
  return blocks.some((block) => block.type === 'tool_use');
}

export function getWorkProcessIconKind(blocks: StreamingBlock[]): WorkProcessIconKind {
  const names = blocks
    .filter((block) => block.type === 'tool_use')
    .map((block) => block.toolName?.toLowerCase());
  if (names.some((name) => name === 'edit' || name === 'write')) return 'edit';
  if (names.includes('bash')) return 'command';
  if (names.some((name) => name === 'read' || name === 'grep' || name === 'glob')) return 'read';
  if (names.includes('skill')) return 'skill';
  if (names.some((name) => name === 'webfetch' || name === 'websearch')) return 'web';
  return 'tool';
}

export function getWorkProcessSummaries(blocks: StreamingBlock[]): WorkProcessSummary[] {
  const toolNames = blocks
    .filter((block) => block.type === 'tool_use')
    .map((block) => block.toolName?.toLowerCase());
  const summaries: WorkProcessSummary[] = [];
  if (toolNames.some((name) => name === 'edit' || name === 'write')) summaries.push('editedFiles');
  if (toolNames.some((name) => name === 'read' || name === 'grep' || name === 'glob')) summaries.push('readFiles');
  if (toolNames.includes('bash')) summaries.push('ranCommands');
  if (toolNames.includes('skill')) summaries.push('loadedSkill');
  if (toolNames.includes('memory')) summaries.push('memoryRecords');
  if (toolNames.includes('todowrite')) summaries.push('updatedProgress');
  if (toolNames.some((name) => name === 'webfetch' || name === 'websearch')) summaries.push('accessedWeb');
  return summaries.length > 0 ? summaries : ['calledTools'];
}

export function groupWorkProcessBlocks(blocks: StreamingBlock[]): WorkProcessEntry[] {
  const entries: WorkProcessEntry[] = [];
  let current: StreamingBlock[] = [];

  const flush = () => {
    if (current.length === 0) return;
    entries.push({ kind: 'process', id: `process-${current[0].id}`, blocks: current });
    current = [];
  };

  for (const block of blocks) {
    if (isStandaloneTaskBlock(block)) {
      flush();
      entries.push({ kind: 'block', block });
      continue;
    }
    if (isProcessBlock(block)) {
      current.push(block);
      continue;
    }
    if (block.type === 'tool_result') {
      if (current.length > 0) current.push(block);
      continue;
    }
    flush();
    entries.push({ kind: 'block', block });
  }
  flush();
  return entries;
}
