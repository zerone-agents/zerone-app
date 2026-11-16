import { PreviewArchiveBudget, type PreviewArchiveLimits } from './preview-archive-budget';

/** Strict USTAR subset matching the viewer parser; links and extended headers fail closed. */
export async function inspectPreviewTar(data: Buffer, limits?: PreviewArchiveLimits): Promise<void> {
  await inspectPreviewTarWithBudget(data, new PreviewArchiveBudget(limits), 0);
}

export async function inspectPreviewTarWithBudget(data: Buffer, budget: PreviewArchiveBudget, depth: number): Promise<void> {
  budget.checkDepth(depth);
  let offset = 0;
  let terminated = false;
  const names = new Set<string>();
  const field = (header: Buffer, start: number, length: number) => {
    const bytes = header.subarray(start, start + length);
    const nul = bytes.indexOf(0);
    return bytes.subarray(0, nul < 0 ? bytes.length : nul).toString('utf8').trim();
  };
  const octal = (value: string): number => {
    if (!/^[0-7]+$/.test(value)) throw new Error('Invalid TAR numeric field');
    const number = parseInt(value, 8);
    if (!Number.isSafeInteger(number)) throw new Error('Invalid TAR numeric field');
    return number;
  };
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      if (!data.subarray(offset).every(byte => byte === 0)) throw new Error('Invalid TAR terminator');
      terminated = true;
      break;
    }
    if (field(header, 257, 6) !== 'ustar') throw new Error('Unsupported TAR header');
    const expected = octal(field(header, 148, 8));
    const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (expected !== checksum) throw new Error('Invalid TAR checksum');
    const name = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    if (!fullName || fullName.startsWith('/') || fullName.includes('\\') || /^[a-z]:/i.test(fullName) || fullName.split('/').includes('..')) {
      throw new Error('Unsafe TAR path');
    }
    if (names.has(fullName)) throw new Error('Duplicate TAR path');
    names.add(fullName);
    const size = octal(field(header, 124, 12));
    const type = field(header, 156, 1);
    const directory = type === '5';
    if (!['', '0', '5'].includes(type) || (fullName.endsWith('/') !== directory) || (directory && size !== 0)) {
      throw new Error('Unsupported TAR entry type or directory data');
    }
    const end = offset + 512 + size;
    const next = offset + 512 + Math.ceil(size / 512) * 512;
    if (end > data.length || next > data.length) throw new Error('Truncated TAR entry');
    const counter = budget.startEntry(depth);
    counter.addBytes(size);
    if (!directory) {
      const contents = data.subarray(offset + 512, end);
      const { inspectNestedArchive } = await import('./preview-nested-archive');
      await inspectNestedArchive(contents, budget, depth + 1, fullName);
    }
    offset = next;
  }
  if (!terminated) throw new Error('Missing or truncated TAR terminator');
}
