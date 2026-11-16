import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { PREVIEW_SOURCE_MAX_BYTES, validatePreviewSource } from './preview-limits';

/**
 * Read a bounded file under a server-trusted root. This helper alone does not
 * authenticate the caller. Ancestor replacement races need platform-specific
 * containment before it is used as a security boundary.
 */
export async function readPreviewFile(trustedRoot: string, filePath: string): Promise<Buffer> {
  const root = await realpath(trustedRoot);
  const target = await realpath(filePath);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('File is outside the authorized scope');
  }
  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) throw new Error('Not a file');
    const current = await stat(target, { bigint: true });
    if (opened.dev !== current.dev || opened.ino !== current.ino) throw new Error('File changed while opening');
    validatePreviewSource(Number(opened.size));
    const output = Buffer.allocUnsafe(PREVIEW_SOURCE_MAX_BYTES + 1);
    let position = 0;
    while (position < output.length) {
      const { bytesRead } = await handle.read(output, position, output.length - position, position);
      if (!bytesRead) break;
      position += bytesRead;
    }
    validatePreviewSource(position);
    return Buffer.from(output.subarray(0, position));
  } finally {
    await handle.close();
  }
}
