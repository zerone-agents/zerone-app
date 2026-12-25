import { updateSessionTitle } from '@/lib/db';
import { normalizeAttachmentFilename } from '@/lib/file-utils';
import { formatAttachmentMarker, readAttachmentMarker } from '@/lib/message-attachments';
import { persistFileToUploadsDir, readImageBase64 } from '@/lib/file-upload';
import { isPathInWorkspace } from '@/lib/permission-policy';
import type { ChatSession, FileAttachment, SkillSelection } from '@/types';
import fs from 'fs';

interface FileMeta {
  id: string;
  name: string;
  type: string;
  size: number;
  filePath: string;
}

export interface ProcessedFileResult {
  savedContent: string;
  fileMeta: FileMeta[] | undefined;
  promptContent: string;
}

export function processFileAttachments(
  content: string,
  displayOverride: string | undefined,
  files: FileAttachment[] | undefined,
  session: ChatSession,
  selection?: SkillSelection,
): ProcessedFileResult {
  let fileMeta: FileMeta[] | undefined;

  if (files && files.length > 0) {
      const workDir = session.working_directory || session.workspace_directory;
      fileMeta = files.map((f) => {
        const normalizedName = normalizeAttachmentFilename(f.name, f.type);
        if (
          f.sourcePath &&
          isPathInWorkspace(f.sourcePath, workDir) &&
          fs.existsSync(f.sourcePath)
        ) {
          const stat = fs.statSync(f.sourcePath);
          return {
            id: f.id,
            name: normalizedName,
            type: f.type,
            size: stat.size,
            filePath: f.sourcePath,
          };
        }
        if (f.data) {
          return persistFileToUploadsDir({ id: f.id, name: f.name, type: f.type, data: f.data }, workDir);
        }
        if (f.filePath && fs.existsSync(f.filePath)) {
          const stat = fs.statSync(f.filePath);
          return { id: f.id, name: normalizedName, type: f.type, size: stat.size, filePath: f.filePath };
        }
        return { id: f.id || `file-${Date.now()}`, name: normalizedName, type: f.type, size: f.size || 0, filePath: '' };
      });
  }

  if (session.title === 'New Chat') {
    const title = content.slice(0, 50) + (content.length > 50 ? '...' : '');
    updateSessionTitle(session.id, title);
  }

  // Only the SDK owns the model transcript. For local recovery rebuild the
  // visible input, excluding transport notices, preview bytes and other blocks.
  const references = fileMeta ? formatAttachmentMarker(fileMeta) : '';
  const promptContent = references + content;
  let text = content;
  let skill: string | undefined;
  if (displayOverride) {
    try {
      const blocks = JSON.parse(displayOverride);
      if (Array.isArray(blocks)) {
        skill = blocks.find(block => block?.type === 'skill' && typeof block.name === 'string')?.name;
        const body = blocks.find(block => block?.type === 'text' && typeof block.text === 'string');
        if (body) {
          text = fileMeta && body.text.startsWith('<!--files:')
            ? readAttachmentMarker(body.text)?.body ?? content : body.text;
        }
      }
    } catch { if (!fileMeta) text = displayOverride; }
  }
  // Only persist the validated identity in local recovery, never in the SDK prompt.
  const skillBlock = selection
    ? { type: 'skill', name: selection.skillName, skillSourceId: selection.skillSourceId }
    : skill ? { type: 'skill', name: skill } : undefined;
  const savedContent = JSON.stringify([...(skillBlock ? [skillBlock] : []), { type: 'text', text: references + text }]);
  return { savedContent, fileMeta, promptContent };
}

export function resolveStreamFiles(
  files: FileAttachment[] | undefined,
  fileMeta: FileMeta[] | undefined,
): FileAttachment[] | undefined {
  if (!files || files.length === 0) return undefined;

  return files.map((f, i) => {
    const meta = fileMeta?.find((m: { id: string }) => m.id === f.id);
    const resolvedFilePath = meta?.filePath;
    let resolvedData = f.data;
    if (resolvedFilePath && f.type.startsWith('image/') && !resolvedData) {
      resolvedData = readImageBase64(resolvedFilePath);
    }
    return {
      id: f.id || `file-${Date.now()}-${i}`,
      name: normalizeAttachmentFilename(f.name, f.type),
      type: f.type,
      size: f.size,
      data: (resolvedFilePath && !f.type.startsWith('image/')) ? '' : resolvedData,
      filePath: resolvedFilePath,
    };
  });
}
