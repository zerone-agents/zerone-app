import { updateSessionTitle } from '@/lib/db';
import { normalizeAttachmentFilename } from '@/lib/file-utils';
import { persistFileToUploadsDir, readImageBase64 } from '@/lib/file-upload';
import { isPathInWorkspace } from '@/lib/permission-policy';
import type { ChatSession, FileAttachment } from '@/types';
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
): ProcessedFileResult {
  let savedContent = displayOverride || content;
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
      if (displayOverride) {
        try {
          const blocks = JSON.parse(displayOverride);
          if (Array.isArray(blocks)) {
            const textBlock = blocks.find((b: { type: string }) => b.type === 'text');
            if (textBlock && typeof textBlock.text === 'string') {
              const stripped = textBlock.text.replace(/^<!--files:.*?-->\n?/, '');
              textBlock.text = `<!--files:${JSON.stringify(fileMeta)}-->${stripped}`;
            }
            savedContent = JSON.stringify(blocks);
          }
        } catch {
          savedContent = `<!--files:${JSON.stringify(fileMeta)}-->${displayOverride}`;
        }
      } else {
        savedContent = `<!--files:${JSON.stringify(fileMeta)}-->${content}`;
      }
  }

  if (session.title === 'New Chat') {
    const title = content.slice(0, 50) + (content.length > 50 ? '...' : '');
    updateSessionTitle(session.id, title);
  }

  // Only SDK checkpointing persists the body. Display overrides remain transient;
  // the actual prompt and attachment references share the SDK transcript.
  const promptContent = fileMeta ? `<!--files:${JSON.stringify(fileMeta)}-->${content}` : content;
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
