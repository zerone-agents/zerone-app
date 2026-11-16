import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

export function computeFileVersion(device: bigint, inode: bigint, content: Buffer): string {
  return createHash('sha256').update(`${device}:${inode}:`).update(content).digest('hex');
}

/** Read content and identity from one handle; this is not an atomic save. */
export async function readFileVersion(filePath: string): Promise<{ content: Buffer; version: string }> {
  const handle = await open(filePath, 'r');
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Error('Not a file');
    const content = await handle.readFile();
    const version = computeFileVersion(stat.dev, stat.ino, content);
    return { content, version };
  } finally {
    await handle.close();
  }
}
