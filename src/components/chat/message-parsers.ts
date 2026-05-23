import type { FileAttachment, StreamingBlock } from '@/types';

export type ParsedContentBlock =
  | { type: 'text'; content: string }
  | { type: 'reasoning'; content: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  | { type: 'compact'; phase?: string; summary?: string; content?: string }
  | { type: 'warning'; content: string }
  | { type: 'skill'; name: string };

export function parseContentBlocks(content: string): ParsedContentBlock[] {
  if (!content.startsWith('[')) {
    return [{ type: 'text', content }];
  }

  try {
    const blocks = JSON.parse(content) as Array<{
      type: string;
      text?: string;
      reasoning?: string;
      id?: string;
      name?: string;
      input?: unknown;
      tool_use_id?: string;
      content?: string;
      is_error?: boolean;
      phase?: string;
      summary?: string;
    }>;

    const result: ParsedContentBlock[] = [];
    for (const block of blocks) {
      if (block.type === 'text' && block.text) {
        result.push({ type: 'text', content: block.text });
      } else if (block.type === 'reasoning' && block.reasoning) {
        result.push({ type: 'reasoning', content: block.reasoning });
      } else if (block.type === 'tool_use' && block.id && block.name) {
        result.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} });
      } else if (block.type === 'tool_result' && block.tool_use_id) {
        result.push({ type: 'tool_result', tool_use_id: block.tool_use_id, content: block.content ?? '', is_error: block.is_error });
      } else if (block.type === 'compact') {
        result.push({ type: 'compact', phase: block.phase, summary: block.summary, content: block.content });
      } else if (block.type === 'warning' && block.content) {
        result.push({ type: 'warning', content: block.content });
      } else if (block.type === 'skill' && block.name) {
        result.push({ type: 'skill', name: block.name });
      }
    }
    return result;
  } catch {
    return [{ type: 'text', content }];
  }
}

export function parseMessageFiles(content: string): { files: FileAttachment[]; text: string } {
  const match = content.match(/^<!--files:(.*?)-->\n?/);
  if (!match) return { files: [], text: content };
  try {
    const files = JSON.parse(match[1]);
    const text = content.slice(match[0].length);
    return { files, text };
  } catch {
    return { files: [], text: content };
  }
}

export function parsedToStreamingBlocks(content: string): StreamingBlock[] {
  const parsed = parseContentBlocks(content).filter(b => b.type !== 'skill');
  return parsed.map((block, index): StreamingBlock => {
    switch (block.type) {
      case 'text':
        return {
          type: 'text',
          id: `text-${index}`,
          content: block.content,
          isStreaming: false,
        };
      case 'reasoning':
        return {
          type: 'reasoning',
          id: `reasoning-${index}`,
          content: block.content,
          isStreaming: false,
        };
      case 'tool_use':
        return {
          type: 'tool_use',
          id: `tu-${block.id}-${index}`,
          toolId: block.id,
          toolName: block.name,
          content: JSON.stringify(block.input),
          isStreaming: false,
        };
      case 'tool_result':
        return {
          type: 'tool_result',
          id: `tr-${block.tool_use_id}-${index}`,
          toolId: block.tool_use_id,
          content: block.content,
          isError: block.is_error,
          isStreaming: false,
        };
      case 'compact':
        return {
          type: 'compact',
          id: `compact-${index}`,
          content: block.content || '',
          isStreaming: false,
          compactPhase: (block.phase as 'start' | 'progress' | 'end' | 'boundary') ?? 'end',
          compactSummary: block.summary,
        };
      case 'warning':
        return {
          type: 'warning',
          id: `warning-${index}`,
          content: block.content,
          isStreaming: false,
        };
    }

  });
}
