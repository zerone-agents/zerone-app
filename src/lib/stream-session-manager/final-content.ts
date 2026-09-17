import type { StreamCore } from './stream-blocks';

export function assembleFinalContent(stream: StreamCore, accumulated: string): string {
  const accumulatedReasoning = stream.accumulatedReasoning;
  const finalToolUses = stream.toolUsesArray;
  const finalToolResults = stream.toolResultsArray;
  const finalBlocks = stream.streamingBlocksArray;
  const hasTools = finalToolUses.length > 0 || finalToolResults.length > 0;
  const hasReasoning = accumulatedReasoning.trim().length > 0;
  const hasBlocks = finalBlocks.length > 0;
  const hasAccumulatedError = accumulated.includes('**Error:**');

  let messageContent = accumulated.trim();
  if (hasBlocks || hasAccumulatedError) {
    const contentBlocks: Array<Record<string, unknown>> = [];
    for (const block of finalBlocks) {
      if (block.type === 'text') {
        contentBlocks.push({ type: 'text', text: block.content });
      } else if (block.type === 'reasoning') {
        contentBlocks.push({ type: 'reasoning', reasoning: block.content, duration: Math.ceil((block.durationMs ?? 0) / 1000) || undefined });
      } else if (block.type === 'tool_use') {
        const toolInfo = finalToolUses.find(t => t.id === block.toolId);
        contentBlocks.push({
          type: 'tool_use',
          id: block.toolId!,
          name: block.toolName!,
          input: toolInfo?.input ?? {},
        });
      } else if (block.type === 'tool_result') {
        contentBlocks.push({
          type: 'tool_result',
          tool_use_id: block.toolId!,
          content: block.content,
          ...(block.isError ? { is_error: true } : {}),
          ...(block.metadata !== undefined ? { metadata: block.metadata } : {}),
        });
      } else if (block.type === 'compact') {
        contentBlocks.push({
          type: 'compact',
          phase: block.compactPhase,
          summary: block.compactSummary,
          content: block.content,
          duration: Math.ceil((block.durationMs ?? 0) / 1000) || undefined,
          ...(block.compactError ? { error: block.compactError } : {}),
          ...(block.compacted === false ? { compacted: false } : {}),
        });
      } else if (block.type === 'warning') {
        contentBlocks.push({ type: 'warning', content: block.content });
      }
    }
    if (contentBlocks.length > 0) {
      messageContent = JSON.stringify(contentBlocks);
    }
  } else if ((hasTools && messageContent) || hasReasoning) {
    const contentBlocks: Array<Record<string, unknown>> = [];
    if (accumulatedReasoning.trim()) {
      contentBlocks.push({ type: 'reasoning', reasoning: accumulatedReasoning.trim() });
    }
    if (accumulated.trim()) {
      contentBlocks.push({ type: 'text', text: accumulated.trim() });
    }
    for (const tu of finalToolUses) {
      contentBlocks.push({ type: 'tool_use', id: tu.id, name: tu.name, input: tu.input });
      const tr = finalToolResults.find(r => r.tool_use_id === tu.id);
      if (tr) {
        contentBlocks.push({ type: 'tool_result', tool_use_id: tr.tool_use_id, content: tr.content });
      }
    }
    messageContent = JSON.stringify(contentBlocks);
  }

  return messageContent;
}
