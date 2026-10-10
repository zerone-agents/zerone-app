import type { CompactPhase, FileAttachment, StreamingBlock } from '@/types';

export type ParsedContentBlock =
  | { type: 'text'; content: string }
  | { type: 'reasoning'; content: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean; metadata?: unknown }
  | { type: 'compact'; phase?: string; summary?: string; content?: string; error?: string; compacted?: boolean }
  | { type: 'warning'; content: string }
  | { type: 'skill'; name: string };

interface RawBlock {
  type: string;
  text?: string;
  reasoning?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string;
  is_error?: boolean;
  metadata?: unknown;
  phase?: string;
  summary?: string;
  error?: string;
  compacted?: boolean;
}

function parseRawBlocks(json: string): RawBlock[] | null {
  const parsed = JSON.parse(json);
  if (!Array.isArray(parsed)) return null;
  return parsed;
}

function toParsedBlock(block: RawBlock): ParsedContentBlock | null {
  if (block.type === 'text' && block.text) return { type: 'text', content: block.text };
  if (block.type === 'reasoning' && block.reasoning) return { type: 'reasoning', content: block.reasoning };
  if (block.type === 'tool_use' && block.id && block.name) return { type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} };
  if (block.type === 'tool_result' && block.tool_use_id) return { type: 'tool_result', tool_use_id: block.tool_use_id, content: block.content ?? '', is_error: block.is_error, metadata: block.metadata };
  if (block.type === 'compact') return { type: 'compact', phase: block.phase, summary: block.summary, content: block.content, error: block.error, compacted: block.compacted };
  if (block.type === 'warning' && block.content) return { type: 'warning', content: block.content };
  if (block.type === 'skill' && block.name) return { type: 'skill', name: block.name };
  return null;
}

export function parseContentBlocks(content: string): ParsedContentBlock[] {
  if (!content.startsWith('[')) {
    return [{ type: 'text', content }];
  }

  try {
    const blocks = parseRawBlocks(content);
    if (!blocks) return [{ type: 'text', content }];
    return blocks.map(toParsedBlock).filter((b): b is ParsedContentBlock => b !== null);
  } catch {
    return [{ type: 'text', content }];
  }
}

export function parseMessageFiles(content: string): { files: FileAttachment[]; text: string } {
  const match = content.match(/<!--files:(.*?)-->\n?/);
  if (!match) return { files: [], text: content };
  try {
    const files = JSON.parse(match[1]);
    if (!Array.isArray(files)) return { files: [], text: content };
    const index = match.index ?? 0;
    const text = content.slice(0, index) + content.slice(index + match[0].length);
    return { files, text };
  } catch {
    return { files: [], text: content };
  }
}

export function parsedToStreamingBlocks(content: string): StreamingBlock[] {
  const parsed = parseContentBlocks(content).filter(b => b.type !== 'skill');
  return parsed.map((block, index): StreamingBlock | null => {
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
          metadata: block.metadata,
        };
      case 'compact':
        return {
          type: 'compact',
          id: `compact-${index}`,
          content: block.content || '',
          isStreaming: false,
          compactPhase: (block.phase as CompactPhase | undefined) ?? 'end',
          compactSummary: block.summary,
          compactError: block.error,
          compacted: block.compacted,
        };
      case 'warning':
        return {
          type: 'warning',
          id: `warning-${index}`,
          content: block.content,
          isStreaming: false,
        };
      default:
        return null;
    }
  }).filter((b): b is StreamingBlock => b !== null);
}
