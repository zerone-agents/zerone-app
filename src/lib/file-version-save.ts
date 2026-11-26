import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { readFileVersion } from './file-version';

type SaveResult = { status: 'saved'; version: string } | { status: 'conflict'; currentVersion: string | null };
const pending = new Map<string, Promise<void>>();

/** Serializes in-process writers, but cannot fence non-cooperating external writers.
 * Authorization and handle-relative path safety must be established by the caller.
 */
export async function saveVersionedFile(
  filePath: string,
  content: string,
  expectedVersion: string,
  options: { copyMetadata: (sourceFd: number, destinationFd: number) => void; afterFinalComparison?: () => Promise<void> },
): Promise<SaveResult> {
  if (!expectedVersion) throw new Error('Missing file version');
  if (!options || typeof options.copyMetadata !== 'function') throw new Error('Metadata preservation is required');
  const target = path.resolve(filePath);
  const previous = pending.get(target) ?? Promise.resolve();
  let release!: () => void;
  const lock = new Promise<void>((resolve) => { release = resolve; });
  pending.set(target, lock);
  await previous;
  try {
    let observed: Awaited<ReturnType<typeof readFileVersion>>;
    try {
      observed = await readFileVersion(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'conflict', currentVersion: null };
      throw error;
    }
    if (observed.version !== expectedVersion) return { status: 'conflict', currentVersion: observed.version };
    const source = await open(target, 'r');
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
    let created = false;
    try {
      const sourceStat = await source.stat();
      if (sourceStat.nlink !== 1) throw new Error('Cannot safely replace a file with multiple hard links');
      const handle = await open(temporary, 'wx', 0o600);
      created = true;
      try {
        options.copyMetadata(source.fd, handle.fd);
        await handle.writeFile(content, 'utf8');
      } finally {
        await handle.close();
      }
      // Revalidate after staging so slow writes do not widen the conflict window.
      // An independent writer can still race between this check and rename.
      let currentVersion: string | null;
      try {
        currentVersion = (await readFileVersion(target)).version;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        currentVersion = null;
      }
      if (currentVersion !== expectedVersion) return { status: 'conflict', currentVersion };
      if (options.afterFinalComparison) await options.afterFinalComparison();
      await rename(temporary, target);
      created = false;
    } finally {
      await source.close();
      if (created) await unlink(temporary).catch(() => {});
    }
    return { status: 'saved', version: (await readFileVersion(target)).version };
  } finally {
    if (pending.get(target) === lock) pending.delete(target);
    release();
  }
}
