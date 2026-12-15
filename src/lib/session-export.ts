import { translate, type Locale, type TranslationKey } from '@/i18n';
import { parseMessageFiles } from './message-attachments';
import type { SessionExportSnapshot } from './session-store/export';

export type SessionExportFormat = 'json' | 'markdown';
type Block = Record<string, unknown>;

export interface ExportAttachment {
  id?: string;
  name: string;
  mediaType?: string;
  size?: number;
  path?: string;
  sourcePath?: string;
  embeddedOmitted: true;
}

function object(value: unknown): value is Block {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const mediaTypes = new Set(['image', 'image_url', 'audio', 'input_audio', 'video', 'file', 'document']);

function reference(value: unknown): string | undefined {
  return typeof value === 'string' && !/^(data|blob):/i.test(value) ? value : undefined;
}

/** Remove payloads only at known media boundaries, not arbitrary tool inputs. */
function mediaReference(block: Block): Block {
  const source = object(block.source) ? block.source : undefined;
  const imageUrl = object(block.image_url) ? block.image_url.url : block.image_url;
  const url = reference(source?.url ?? imageUrl ?? block.url);
  return {
    type: block.type,
    ...(typeof block.name === 'string' ? { name: block.name } : {}),
    ...(typeof block.filename === 'string' ? { filename: block.filename } : {}),
    ...(typeof block.file_id === 'string' ? { fileId: block.file_id } : {}),
    ...(typeof (source?.media_type ?? block.mimeType) === 'string' ? { mediaType: source?.media_type ?? block.mimeType } : {}),
    ...(url ? { url } : {}),
    ...(reference(block.filePath) ? { path: reference(block.filePath) } : {}),
    embeddedOmitted: true,
  };
}

function resourceReference(block: Block): Block | undefined {
  if (block.type !== 'resource' || !object(block.resource)
    || typeof block.resource.uri !== 'string' || typeof block.resource.blob !== 'string') return;
  return { type: 'resource', resource: {
    ...(reference(block.resource.uri) ? { uri: reference(block.resource.uri) } : {}),
    ...(typeof block.resource.mimeType === 'string' ? { mimeType: block.resource.mimeType } : {}),
    embeddedOmitted: true,
  } };
}

/** SDK MCP results concatenate text and JSON-encoded media without delimiters. */
function exportToolText(text: string): string {
  let output = '';
  let copied = 0;
  const starts = /\{(?=\s*"[^"\r\n]+"\s*:)/g;
  let match: RegExpExecArray | null;
  while ((match = starts.exec(text))) {
    const start = match.index;
    let depth = 0, quoted = false, escaped = false, end = -1;
    for (let i = start; i < text.length; i++) {
      const char = text[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) { end = i + 1; break; }
    }
    if (end < 0) continue;
    try {
      const value: unknown = JSON.parse(text.slice(start, end));
      if (!object(value)) continue;
      const hasMediaPayload = (value.type === 'image' || value.type === 'audio')
        && typeof value.mimeType === 'string' && typeof value.data === 'string';
      const replacement = resourceReference(value) ??
        (hasMediaPayload ? mediaReference(value) : undefined);
      if (replacement) {
        output += text.slice(copied, start) + JSON.stringify(replacement);
        copied = end;
      }
      // Ordinary JSON tool output, including nested objects and escaped text,
      // is not reinterpreted or reformatted.
      starts.lastIndex = end;
    } catch { /* Unrecognized tool text remains unchanged. */ }
  }
  return output + text.slice(copied);
}

function exportBlock(value: unknown, isMcpResult = false): Block {
  if (!object(value)) return { type: 'unknown', value };
  if (typeof value.type === 'string' && mediaTypes.has(value.type)) return mediaReference(value);
  const resource = resourceReference(value);
  if (resource) return resource;
  if (value.type === 'tool_result') {
    if (typeof value.content === 'string' && isMcpResult) {
      return { ...value, content: exportToolText(value.content) };
    }
    if (Array.isArray(value.content)) return { ...value, content: value.content.map(item => exportBlock(item)) };
  }
  return { ...value };
}

function splitAttachments(text: string): { text: string; attachments: ExportAttachment[] } {
  const parsed = parseMessageFiles(text);
  const files: unknown[] = parsed.files;
  // Malformed metadata is user text, not permission to drop content.
  if (!files.length || !files.every(file => object(file) && typeof file.name === 'string')) {
    return { text, attachments: [] };
  }
  const attachments = files.map(file => {
    const value = file as Block;
    return {
      name: value.name as string,
      ...(typeof value.id === 'string' ? { id: value.id } : {}),
      ...(typeof value.type === 'string' ? { mediaType: value.type } : {}),
      ...(typeof value.size === 'number' && Number.isFinite(value.size) && value.size >= 0 ? { size: value.size } : {}),
      ...(reference(value.filePath) ? { path: reference(value.filePath) } : {}),
      ...(reference(value.sourcePath) ? { sourcePath: reference(value.sourcePath) } : {}),
      embeddedOmitted: true as const,
    };
  });
  return { text: parsed.text, attachments };
}

/** A versioned sharing format, not an SDK backup or session import format. */
export function buildSessionExportDocument(snapshot: SessionExportSnapshot) {
  // Pure callers without store provenance can still resolve visible calls in
  // sequence. Production snapshots supply authoritative per-result positions.
  const visibleCalls = new Map<string, boolean>();
  return {
    schemaVersion: 1,
    exportedAt: snapshot.exportedAt,
    scope: 'current_branch',
    persistedOnly: true,
    hiddenMessagesIncluded: false,
    legacyArchiveIncluded: false,
    attachmentMode: 'references_only',
    session: snapshot.session,
    messages: snapshot.messages.map(message => {
      const attachments: ExportAttachment[] = [];
      const mcpResults = message.mcpToolResultIndices === undefined ? undefined : new Set(message.mcpToolResultIndices);
      const content = (message.blocks ?? [{ type: 'text', text: message.content }]).map((value, index) => {
        if (object(value) && value.type === 'tool_use' && message.role === 'assistant' && typeof value.id === 'string') {
          visibleCalls.set(value.id, typeof value.name === 'string' && value.name.startsWith('mcp__'));
        }
        if (message.role === 'user' && object(value) && value.type === 'text' && typeof value.text === 'string') {
          const parsed = splitAttachments(value.text);
          attachments.push(...parsed.attachments);
          return { ...value, text: parsed.text };
        }
        const isMcpResult = mcpResults ? mcpResults.has(index)
          : object(value) && value.type === 'tool_result' && typeof value.tool_use_id === 'string' && visibleCalls.get(value.tool_use_id) === true;
        return exportBlock(value, isMcpResult);
      });
      return {
        id: message.id,
        role: message.role,
        createdAt: message.created_at,
        sources: message.sources ?? [],
        content,
        attachments,
        ...(message.durationMs !== undefined ? { durationMs: message.durationMs } : {}),
        ...(message.token_usage ? { tokenUsage: message.token_usage } : {}),
        ...(message.feedback ? { feedback: message.feedback } : {}),
      };
    }),
  };
}

export type SessionExportDocument = ReturnType<typeof buildSessionExportDocument>;

/** A longer fence keeps literal backticks in tool output from ending the block. */
function fenced(text: string, language = ''): string {
  let longest = 2;
  for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const fence = '`'.repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

function inline(text: string): string {
  return text.replace(/[\r\n]/g, ' ').replace(/[\\`*_{}[\]()#+.!|<>]/g, '\\$&');
}

function json(value: unknown): string {
  return fenced(JSON.stringify(value, null, 2) ?? 'null', 'json');
}

export function sessionExportMarkdown(document: SessionExportDocument, locale: Locale): string {
  const t = (key: TranslationKey) => translate(locale, key);
  const renderBlock = (block: Block): string => {
    switch (block.type) {
      case 'text': return typeof block.text === 'string' ? block.text : json(block);
      case 'thinking':
      case 'reasoning': return `### ${t('sessionExport.reasoning')}\n\n${fenced(String(block.reasoning ?? block.thinking ?? ''))}`;
      case 'tool_use': return [
        `### ${t('sessionExport.toolCall')}: ${inline(String(block.name ?? ''))}`,
        `${t('sessionExport.toolId')}: ${inline(String(block.id ?? ''))}`,
        `#### ${t('sessionExport.input')}`,
        json(block.input),
      ].join('\n\n');
      case 'tool_result': {
        const body = typeof block.content === 'string' ? fenced(block.content)
          : Array.isArray(block.content) ? block.content.map(item => renderBlock(object(item) ? item : exportBlock(item))).join('\n\n')
          : json(block.content);
        return [
          `### ${t('sessionExport.toolResult')}${block.is_error ? ` (${t('sessionExport.error')})` : ''}`,
          `${t('sessionExport.toolId')}: ${inline(String(block.tool_use_id ?? ''))}`,
          body,
        ].join('\n\n');
      }
      case 'compact': return `### ${t('sessionExport.compaction')}\n\n${String(block.summary ?? block.content ?? block.error ?? '')}`;
      case 'code': return fenced(String(block.code ?? ''), String(block.language ?? '').replace(/[^\w+-]/g, ''));
      default:
        if (typeof block.type === 'string' && mediaTypes.has(block.type)) {
          return `### ${t('sessionExport.attachment')}\n\n${t('sessionExport.embeddedOmitted')}\n\n${json(block)}`;
        }
        return `### ${t('sessionExport.unknownBlock')}\n\n${json(block)}`;
    }
  };
  const sections = [
    `# ${inline(document.session.title)}`,
    `${t('sessionExport.exportedAt')}: ${document.exportedAt}`,
    `${t('sessionExport.sessionId')}: ${inline(document.session.id)}`,
    ...(document.session.branchId ? [`${t('sessionExport.branchId')}: ${inline(document.session.branchId)}`] : []),
    `${t('sessionExport.scopeNotice')}`,
  ];
  for (const message of document.messages) {
    sections.push('---', `## ${t(`sessionExport.${message.role}`)} — ${message.createdAt}`);
    for (const block of message.content) sections.push(renderBlock(block));
    if (message.attachments.length) {
      sections.push(`### ${t('sessionExport.attachments')}`);
      for (const attachment of message.attachments) {
        const details = [
          attachment.name,
          ...(attachment.mediaType ? [`${t('sessionExport.mediaType')}: ${attachment.mediaType}`] : []),
          ...(attachment.size !== undefined ? [`${t('sessionExport.size')}: ${attachment.size} B`] : []),
          ...(attachment.path ? [`${t('sessionExport.localPath')}: ${attachment.path}`] : []),
          ...(attachment.sourcePath && attachment.sourcePath !== attachment.path ? [`${t('sessionExport.sourcePath')}: ${attachment.sourcePath}`] : []),
        ];
        sections.push(fenced(details.join('\n')));
      }
    }
  }
  return sections.join('\n\n') + '\n';
}

export function sessionExportFilename(title: string, format: SessionExportFormat): string {
  // Fits the byte limit even with four-byte UTF-8 title characters.
  const name = Array.from(title.toWellFormed().replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')).slice(0, 50).join('')
    .replace(/[. ]+$/g, '').trim() || 'conversation';
  // Prefix also avoids reserved DOS basenames (CON, PRN, AUX, NUL).
  return `conversation-${name}.${format === 'json' ? 'json' : 'md'}`;
}

export function formatSessionExport(snapshot: SessionExportSnapshot, format: SessionExportFormat, locale: Locale) {
  const document = buildSessionExportDocument(snapshot);
  return {
    body: format === 'json' ? JSON.stringify(document, null, 2) + '\n' : sessionExportMarkdown(document, locale),
    contentType: format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
    filename: sessionExportFilename(snapshot.session.title, format),
  };
}
