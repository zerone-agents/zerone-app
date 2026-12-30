import { updateSessionTitle } from '@/lib/db';
import { normalizeAttachmentFilename } from '@/lib/file-utils';
import { formatAttachmentMarker, readAttachmentMarker } from '@/lib/message-attachments';
import { persistFileToUploadsDir, readImageBase64 } from '@/lib/file-upload';
import { isPathInWorkspace } from '@/lib/permission-policy';
import type { ChatSession, FileAttachment, SkillSelection } from '@/types';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'node:crypto';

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
  pendingTitle?: string;
  stagedUploads?: {
    stagingRoot: string;
    files: Array<{
      stagedPath: string;
      finalPath: string;
      fileIndex: number;
      uploadDir: string;
      stamp: number;
      safeName: string;
    }>;
  };
}

export interface ProcessFileAttachmentsOptions {
  /** Write upload bytes to a private staging name; commit after delivery confirmation. */
  stageUploads?: boolean;
  /** Return the title update instead of writing it before delivery is confirmed. */
  deferTitleUpdate?: boolean;
}

// Keep marker rendering attached to the processed result without exposing a
// closure/function on the serializable result object. Promotion can rewrite
// fileMeta.filePath on EEXIST retry; commitStagedAttachments re-renders both
// markers from the settled fileMeta paths before callers build input/prompt.
const contentRefreshers = new WeakMap<ProcessedFileResult, () => void>();

export function processFileAttachments(
  content: string,
  displayOverride: string | undefined,
  files: FileAttachment[] | undefined,
  session: ChatSession,
  selection?: SkillSelection,
  options: ProcessFileAttachmentsOptions = {},
): ProcessedFileResult {
  let fileMeta: FileMeta[] | undefined;
  let pendingTitle: string | undefined;
  const workDir = session.working_directory || session.workspace_directory;
  const stagingRoot = options.stageUploads && files?.some(f => f.data)
    ? path.join(workDir, '.zerone-upload-staging', randomUUID())
    : undefined;
  const stagedUploads: NonNullable<ProcessedFileResult['stagedUploads']> = {
    stagingRoot: stagingRoot ?? '',
    files: [],
  };
  try {
    if (files && files.length > 0) {
      fileMeta = files.map((f, fileIndex) => {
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
          if (stagingRoot) {
            const uploadDirPath = path.join(workDir, '.zerone-uploads');
            const safeName = path.basename(normalizedName).replace(/[\\/:*?"<>|]/g, '_');
            const stamp = Date.now();
            // Every attachment owns an identifier outside its (possibly case-only
            // differing) filename so case-insensitive filesystems cannot alias
            // two paths that differ only in spelling.
            const finalPath = createStagedFinalPath(uploadDirPath, stamp, safeName);
            // Each input gets its own staging root: byte-identical names in the
            // same millisecond can never overwrite or rename each other's source.
            const persisted = persistFileToUploadsDir(
              { id: f.id, name: normalizedName, type: f.type, data: f.data },
              path.join(stagingRoot, String(fileIndex)),
            );
            stagedUploads.files.push({
              stagedPath: persisted.filePath,
              finalPath,
              fileIndex,
              uploadDir: uploadDirPath,
              stamp,
              safeName,
            });
            return { ...persisted, name: normalizedName, filePath: finalPath };
          }
          return persistFileToUploadsDir({ id: f.id, name: f.name, type: f.type, data: f.data }, workDir);
        }
        if (f.filePath && fs.existsSync(f.filePath)) {
          const stat = fs.statSync(f.filePath);
          return { id: f.id, name: normalizedName, type: f.type, size: stat.size, filePath: f.filePath };
        }
        return { id: f.id || `file-${Date.now()}`, name: normalizedName, type: f.type, size: f.size || 0, filePath: '' };
      });
    }
  } catch (error) {
    cleanupStagedUploadRecord(stagingRoot ? stagedUploads : undefined);
    throw error;
  }

  if (session.title === 'New Chat') {
    const title = content.slice(0, 50) + (content.length > 50 ? '...' : '');
    if (options.deferTitleUpdate) pendingTitle = title;
    else updateSessionTitle(session.id, title);
  }

  // Only the SDK owns the model transcript. For local recovery rebuild the
  // visible input, excluding transport notices, preview bytes and other blocks.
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
  const result: ProcessedFileResult = {
    savedContent: '',
    fileMeta,
    promptContent: '',
    ...(pendingTitle ? { pendingTitle } : {}),
    ...(options.stageUploads && stagedUploads.files.length > 0 ? { stagedUploads } : {}),
  };
  const refreshContent = () => {
    const references = result.fileMeta ? formatAttachmentMarker(result.fileMeta) : '';
    result.promptContent = references + content;
    result.savedContent = JSON.stringify([
      ...(skillBlock ? [skillBlock] : []),
      { type: 'text', text: references + text },
    ]);
  };
  refreshContent();
  contentRefreshers.set(result, refreshContent);
  return result;
}

function createStagedFinalPath(uploadDir: string, stamp: number, safeName: string): string {
  const uniqueId = randomUUID().replaceAll('-', '').slice(0, 16);
  return path.join(uploadDir, `${stamp}-${uniqueId}-${safeName}`);
}

/**
 * Promote staged upload bytes before the delivery/registration transaction.
 * Exclusive destination creation plus fresh-identifier retries ensure a
 * concurrent writer or a case-insensitive alias can never be overwritten.
 * Returns a rollback that removes only the final files moved by this call if
 * registration is rejected; on failure it already removes any partial output.
 */
export function commitStagedAttachments(result: ProcessedFileResult): () => void {
  const staged = result.stagedUploads;
  if (!staged) return () => {};
  const moved: string[] = [];
  try {
    for (const file of staged.files) {
      fs.mkdirSync(path.dirname(file.finalPath), { recursive: true });
      let finalPath = file.finalPath;
      let conflicts = 0;
      while (true) {
        try {
          fs.copyFileSync(file.stagedPath, finalPath, fs.constants.COPYFILE_EXCL);
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || conflicts >= 8) throw error;
          conflicts++;
          finalPath = createStagedFinalPath(file.uploadDir, file.stamp, file.safeName);
        }
      }
      if (finalPath !== file.finalPath) {
        file.finalPath = finalPath;
        const meta = result.fileMeta?.[file.fileIndex];
        if (meta) meta.filePath = finalPath;
      }
      moved.push(finalPath);
    }
  } catch (error) {
    for (const movedPath of moved) {
      try { fs.rmSync(movedPath, { force: true }); } catch { /* best effort */ }
    }
    cleanupStagedAttachments(result);
    throw error;
  }
  cleanupStagedUploadRecord(staged);
  result.stagedUploads = undefined;
  // Re-render both attachment markers after promotion (including EEXIST path
  // retries) so input recovery, promptContent and SDK user input share the exact
  // final fileMeta.filePath values.
  contentRefreshers.get(result)?.();
  contentRefreshers.delete(result);
  return () => {
    for (const movedPath of moved) {
      try { fs.rmSync(movedPath, { force: true }); } catch { /* best effort */ }
    }
  };
}

function cleanupStagedUploadRecord(staged: NonNullable<ProcessedFileResult['stagedUploads']> | undefined): void {
  if (!staged || !staged.stagingRoot) return;
  for (const file of staged.files) {
    try { fs.rmSync(file.stagedPath, { force: true }); } catch { /* best effort */ }
  }
  try { fs.rmSync(staged.stagingRoot, { recursive: true, force: true }); } catch { /* best effort */ }
  const parent = path.dirname(staged.stagingRoot);
  try {
    if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
  } catch { /* best effort */ }
}

/** Remove staged upload bytes when a request ends without delivery. */
export function cleanupStagedAttachments(result: ProcessedFileResult | undefined): void {
  const staged = result?.stagedUploads;
  if (!staged) return;
  cleanupStagedUploadRecord(staged);
  result.stagedUploads = undefined;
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
