import { isImageFile } from '@/types';
import type { FileAttachment } from '@/types';

// Remove only the exact generated attachment preamble, corroborated by the
// persisted file metadata. Ordinary user text and unknown prompt formats survive.
function isAttachmentPreamble(prefix: string, files: unknown[]): boolean {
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
  const match = content.match(/<!--files:(.*?)-->\n?/);
  if (!match) return { files: [], text: content };
  try {
    const files = JSON.parse(match[1]);
    if (!Array.isArray(files)) return { files: [], text: content };
    const index = match.index ?? 0;
    const prefix = content.slice(0, index);
    const text = (isAttachmentPreamble(prefix, files) ? '' : prefix) + content.slice(index + match[0].length);
    return { files, text };
  } catch {
    return { files: [], text: content };
  }
}
