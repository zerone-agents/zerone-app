import type { FileAttachment } from '@/types';

export type ParsedContentBlock =
  | { type: 'text'; content: string }
  | { type: 'reasoning'; content: string; duration?: number }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export function parseContentBlocks(content: string): ParsedContentBlock[] {
  if (!content.startsWith('[')) {
    return [{ type: 'text', content }];
  }

  try {
    const blocks = JSON.parse(content) as Array<{
      type: string;
      text?: string;
      reasoning?: string;
      duration?: number;
      id?: string;
      name?: string;
      input?: unknown;
      tool_use_id?: string;
      content?: string;
      is_error?: boolean;
    }>;

    const result: ParsedContentBlock[] = [];
    for (const block of blocks) {
      if (block.type === 'text' && block.text) {
        result.push({ type: 'text', content: block.text });
      } else if (block.type === 'reasoning' && block.reasoning) {
        result.push({ type: 'reasoning', content: block.reasoning, duration: block.duration });
      } else if (block.type === 'tool_use' && block.id && block.name) {
        result.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} });
      } else if (block.type === 'tool_result' && block.tool_use_id) {
        result.push({ type: 'tool_result', tool_use_id: block.tool_use_id, content: block.content ?? '', is_error: block.is_error });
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
