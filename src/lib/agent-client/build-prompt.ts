import type { ContentBlockParam } from '@zerone-agent/agent-sdk';
import type { FileAttachment } from '@/types';
import { isImageFile } from '@/types';
import fs from 'fs';
import path from 'path';
import { resizeImageBase64 } from '../image-resize';

export function getUploadedFilePaths(files: FileAttachment[], workDir: string): string[] {
  const paths: string[] = [];
  let uploadDir: string | undefined;
  for (const file of files) {
    if (file.sourcePath && fs.existsSync(/* turbopackIgnore: true */ file.sourcePath)) {
      paths.push(file.sourcePath);
    } else if (file.filePath) {
      paths.push(file.filePath);
    } else {
      if (!uploadDir) {
        uploadDir = path.join(workDir, '.zerone-uploads');
        if (!fs.existsSync(/* turbopackIgnore: true */ uploadDir)) {
          try {
            fs.mkdirSync(/* turbopackIgnore: true */ uploadDir, { recursive: true });
          } catch {
            console.warn('[agent-client] Failed to create upload directory:', uploadDir);
          }
        }
      }
      const safeName = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, '_');
      const filePath = path.join(uploadDir!, `${Date.now()}-${safeName}`);
      const buffer = Buffer.from(file.data, 'base64');
      try {
        fs.writeFileSync(/* turbopackIgnore: true */ filePath, buffer);
      } catch {
        console.warn('[agent-client] Failed to write uploaded file:', filePath);
        continue;
      }
      paths.push(filePath);
    }
  }
  return paths;
}

export function buildPromptWithHistory(
  prompt: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>,
): string {
  if (!history || history.length === 0) return prompt;

  const lines: string[] = [
    '<conversation_history>',
    '(This is a summary of earlier conversation turns for context. Tool calls shown here were already executed — do not repeat them or output their markers as text.)',
  ];
  for (const msg of history) {
    let content = msg.content;
    if (msg.role === 'assistant' && content.startsWith('[')) {
      try {
        const blocks = JSON.parse(content);
        const parts: string[] = [];
        for (const b of blocks) {
          if (b.type === 'text' && b.text) parts.push(b.text);
        }
        content = parts.length > 0 ? parts.join('\n') : '(assistant used tools)';
      } catch {
        // Not JSON, use as-is
      }
    }
    lines.push(`${msg.role === 'user' ? 'Human' : 'Assistant'}: ${content}`);
  }
  lines.push('</conversation_history>');
  lines.push('');
  lines.push(prompt);
  return lines.join('\n');
}

export interface BuildFinalPromptOptions {
  prompt: string;
  files?: FileAttachment[];
  imageAgentMode?: boolean;
  useHistory: boolean;
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
  workingDirectory: string;
}

export async function buildFinalPrompt(opts: BuildFinalPromptOptions): Promise<string | ContentBlockParam[]> {
  const { prompt, files, imageAgentMode, useHistory, conversationHistory, workingDirectory } = opts;

  const basePrompt = useHistory
    ? buildPromptWithHistory(prompt, conversationHistory)
    : prompt;

  if (!files || files.length === 0) return basePrompt;

  const imageFiles = files.filter(f => isImageFile(f.type));
  const nonImageFiles = files.filter(f => !isImageFile(f.type));

  let textPrompt = basePrompt;
  if (nonImageFiles.length > 0) {
    const savedPaths = getUploadedFilePaths(nonImageFiles, workingDirectory);
    const fileReferences = savedPaths
      .map((p, i) => {
        const uploadDir = path.join(workingDirectory, '.zerone-uploads');
        const isWorkDir = (p.startsWith(workingDirectory + path.sep) || p === workingDirectory) && !p.startsWith(uploadDir + path.sep);
        return isWorkDir
          ? `[File from working directory: ${p} (${nonImageFiles[i].name})]`
          : `[User attached file: ${p} (${nonImageFiles[i].name})]`;
      })
      .join('\n');
    textPrompt = `${fileReferences}\n\nPlease read the attached file(s) above using your Read tool, then respond to the user's message:\n\n${basePrompt}`;
  }

  if (imageFiles.length > 0) {
    const textWithImageRefs = imageAgentMode
      ? textPrompt
      : (() => {
        const imagePaths = getUploadedFilePaths(imageFiles, workingDirectory);
        const imageReferences = imagePaths
          .map((p, i) => {
            const uploadDir = path.join(workingDirectory, '.zerone-uploads');
            const isWorkDir = (p.startsWith(workingDirectory + path.sep) || p === workingDirectory) && !p.startsWith(uploadDir + path.sep);
            return isWorkDir
              ? `[Image from working directory: ${p} (${imageFiles[i].name})]`
              : `[User attached image: ${p} (${imageFiles[i].name})]`;
          })
          .join('\n');
        return `${imageReferences}\n\n${textPrompt}`;
      })();

    const contentBlocks: Array<
      | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; data: string } }
      | { type: 'text'; text: string }
    > = [];

    for (const img of imageFiles) {
      const resized = await resizeImageBase64(img.data, img.type || 'image/png');
      contentBlocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: resized.type,
          data: resized.data,
        },
      });
    }

    contentBlocks.push({ type: 'text', text: textWithImageRefs });

    return contentBlocks as ContentBlockParam[];
  }

  return textPrompt;
}
