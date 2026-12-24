import { isImageFile } from '@/types';
import type { FileAttachment } from '@/types';

export function formatAttachmentMarker(files: readonly Pick<FileAttachment, 'id' | 'name' | 'type' | 'size'>[]): string {
  return `<!--files:${JSON.stringify(files).replaceAll('>', '\\u003e')}-->`;
}

/** Older previews used raw JSON: a filename can contain even the literal "]-->". */
export function readAttachmentMarker(content: string): { files: FileAttachment[]; body: string } | undefined {
  const marker = '<!--files:';
  if (!content.startsWith(marker)) return;
  let quoted = false;
  for (let i = marker.length; i < content.length; i++) {
    if (quoted && content[i] === '\\') { i++; continue; }
    if (content[i] === '"') quoted = !quoted;
    if (quoted || content[i] !== ']' || !content.startsWith(']-->', i)) continue;
    try {
      const files = JSON.parse(content.slice(marker.length, i + 1));
      if (Array.isArray(files)) return { files, body: content.slice(i + 4) };
    } catch { /* Treat malformed metadata as ordinary text. */ }
    return;
  }
}

// Remove only the exact generated attachment preamble, corroborated by the
// persisted file metadata. Ordinary user text and unknown prompt formats survive.
export function isAttachmentPreamble(prefix: string, files: unknown[]): boolean {
  if (!prefix || files.length === 0) return false;
  const valid = files.every(file => file && typeof file === 'object'
    && 'name' in file && typeof file.name === 'string'
    && 'filePath' in file && typeof file.filePath === 'string' && file.filePath.length > 0
    && 'type' in file && typeof file.type === 'string');
  if (!valid) return false;
  const metadata = files as Pick<FileAttachment, 'name' | 'filePath' | 'type'>[];
  let rest = prefix;
  const consume = (group: typeof metadata, kind: 'Image' | 'File'): boolean => {
    for (let i = 0; i < group.length; i++) {
      const file = group[i];
      const suffix = `${file.filePath} (${file.name})]${i === group.length - 1 ? '\n\n' : '\n'}`;
      const options = [`[User attached ${kind.toLowerCase()}: ${suffix}`, `[${kind} from working directory: ${suffix}`];
      const matched = options.find(value => rest.startsWith(value));
      if (!matched) return false;
      rest = rest.slice(matched.length);
    }
    return true;
  };
  const images = metadata.filter(file => isImageFile(file.type));
  const documents = metadata.filter(file => !isImageFile(file.type));
  // Image-agent mode intentionally omits image references.
  if (images.length && (rest.startsWith('[User attached image: ') || rest.startsWith('[Image from working directory: '))) {
    if (!consume(images, 'Image')) return false;
  }
  if (documents.length) {
    if (!consume(documents, 'File')) return false;
    const instruction = "Please read the attached file(s) above using your Read tool, then respond to the user's message:\n\n";
    if (!rest.startsWith(instruction)) return false;
    rest = rest.slice(instruction.length);
  }
  return rest === '';
}

export function parseMessageFiles(content: string): { files: FileAttachment[]; text: string } {
  const index = content.indexOf('<!--files:');
  const marker = index < 0 ? undefined : readAttachmentMarker(content.slice(index));
  if (!marker) return { files: [], text: content };
  const prefix = content.slice(0, index);
  const text = (isAttachmentPreamble(prefix, marker.files) ? '' : prefix) + marker.body.replace(/^\n/, '');
  return { files: marker.files, text };
}
