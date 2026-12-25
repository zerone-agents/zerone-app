import { isImageFile, type CompactPhase, type StreamingBlock } from '@/types';
import { isAttachmentPreamble, parseMessageFiles, readAttachmentMarker } from '@/lib/message-attachments';

export { parseMessageFiles } from '@/lib/message-attachments';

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
  source?: { type?: string; media_type?: string; data?: string };
  reasoning?: string;
  id?: string;
  name?: string;
  skillSourceId?: string;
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

const strippedImage = /^\[Image: image\/(?:jpeg|png|webp|gif), (?:\d+B|\d+\.\d[KM]B) \u2014 removed to fit request size limit\]$/;

// SDK 4.2.9 replaces the oldest images with text in-place. Match the
// whole image(s) + prompt shape, not a placeholder or a marker alone.
function sdkAttachments(blocks: RawBlock[]) {
  const prompt = blocks.at(-1);
  if (prompt?.type !== 'text' || typeof prompt.text !== 'string') return;
  const index = prompt.text.indexOf('<!--files:');
  if (index < 0) return;
  let i = 0;
  while (i < blocks.length - 1 && blocks[i]?.type === 'text' && strippedImage.test(blocks[i].text ?? '')) i++;
  if (!blocks.slice(i, -1).every(block => block?.type === 'image' && block.source?.type === 'base64'
    && typeof block.source.data === 'string' && typeof block.source.media_type === 'string'
    && block.source.media_type.startsWith('image/'))) return;

  const marker = readAttachmentMarker(prompt.text.slice(index));
  if (!marker?.files.length || !marker.files.every(file => file && typeof file.id === 'string' && file.id
    && Number.isSafeInteger(file.size) && file.size >= 0 && typeof file.type === 'string'
    && typeof file.name === 'string' && file.name && typeof file.filePath === 'string' && file.filePath)) return;
  const images = marker.files.filter(file => isImageFile(file.type)).length;
  if (images !== blocks.length - 1) return;
  // Only image-agent mode omits the path preamble for images.
  if (index === 0 ? images !== marker.files.length : !isAttachmentPreamble(prompt.text.slice(0, index), marker.files)) return;
  return { files: marker.files, text: marker.body.replace(/^\n/, '') };
}

/** History, copy and rollback must agree on the user-visible part of the same turn. */
export function parseUserInput(content: string, source: 'sdk' | 'local' | 'literal') {
  let blocks: RawBlock[] | null = null;
  if (content.startsWith('[')) {
    try { blocks = parseRawBlocks(content); } catch { /* A path preamble also starts with [. */ }
  }
  const skill = blocks?.find(block => block?.type === 'skill' && typeof block.name === 'string');
  const skillName = skill?.name ?? null;
  const first = blocks?.find(block => block?.type === 'text');
  const text = typeof first?.text === 'string' ? first.text : typeof first?.content === 'string' ? first.content : content;
  if (source !== 'sdk') return {
    ...(source === 'local' ? parseMessageFiles(text) : { text, files: [] }), skillName,
    ...(typeof skill?.skillSourceId === 'string' ? { skillSourceId: skill.skillSourceId } : {}),
  };
  const attachment = sdkAttachments(blocks ?? [{ type: 'text', text }]);
  return { ...(attachment ?? { text, files: [] }), skillName };
}

export function parseContentBlocks(content: string, options?: { sdkUser: boolean }): ParsedContentBlock[] {
  if (!content.startsWith('[')) {
    return [{ type: 'text', content }];
  }

  try {
    const blocks = parseRawBlocks(content);
    if (!blocks) return [{ type: 'text', content }];
    const visible = options?.sdkUser && sdkAttachments(blocks) ? blocks.slice(-1) : blocks;
    return visible.map(toParsedBlock).filter((b): b is ParsedContentBlock => b !== null);
  } catch {
    return [{ type: 'text', content }];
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
