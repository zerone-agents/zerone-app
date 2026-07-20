import fs from 'fs';
import path from 'path';
import { normalizeAttachmentFilename } from '@/lib/file-utils';

export interface PersistedFile {
  id: string;
  name: string;
  type: string;
  size: number;
  filePath: string;
}

export function persistFileToUploadsDir(
  file: { id?: string; name: string; type: string; data: string },
  workDir: string,
): PersistedFile {
  const uploadDir = path.join(workDir, '.zerone-uploads');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
  const normalizedName = normalizeAttachmentFilename(file.name, file.type);
  const safeName = path.basename(normalizedName).replace(/[\\/:*?"<>|]/g, '_');
  const filePath = path.join(uploadDir, `${Date.now()}-${safeName}`);
  const buffer = Buffer.from(file.data, 'base64');
  fs.writeFileSync(filePath, buffer);
  return {
    id: file.id || `file-${Date.now()}`,
    name: normalizedName,
    type: file.type,
    size: buffer.length,
    filePath,
  };
}

export function readImageBase64(filePath: string): string {
  const buffer = fs.readFileSync(filePath);
  return buffer.toString('base64');
}
