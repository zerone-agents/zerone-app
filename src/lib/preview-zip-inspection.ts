import * as yauzl from 'yauzl';
import { DOMParser } from '@xmldom/xmldom';
import { PreviewArchiveBudget, type PreviewArchiveLimits } from './preview-archive-budget';

/** Preflights ZIP containers by counting actual decompressed bytes, including nested ZIPs.
 * This does not protect a subsequent parser from its own bugs or other archive formats.
 */
export async function inspectPreviewZip(data: Buffer, limits?: PreviewArchiveLimits): Promise<void> {
  const budget = new PreviewArchiveBudget(limits);
  await inspectPreviewZipWithBudget(data, budget, 0);
}

export async function inspectPreviewZipWithBudget(data: Buffer, budget: PreviewArchiveBudget, depth: number): Promise<void> {
  budget.checkDepth(depth);
  const archive = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.fromBuffer(data, { lazyEntries: true, autoClose: false, strictFileNames: true }, (error, file) => {
      if (error) reject(error); else resolve(file);
    });
  });
  try {
    const names = new Set<string>();
    const relationships: Buffer[] = [];
    while (true) {
      const entry = await new Promise<yauzl.Entry | null>((resolve, reject) => {
        const onError = (error: Error) => { cleanup(); reject(error); };
        const onEntry = (value: yauzl.Entry) => { cleanup(); resolve(value); };
        const onEnd = () => { cleanup(); resolve(null); };
        const cleanup = () => { archive.off('error', onError); archive.off('entry', onEntry); archive.off('end', onEnd); };
        archive.once('error', onError);
        archive.once('entry', onEntry);
        archive.once('end', onEnd);
        archive.readEntry();
      });
      if (!entry) break;
      const name = entry.fileName;
      if (yauzl.validateFileName(name) || name.includes('\\') || /^[a-z]:/i.test(name)) throw new Error('Unsafe archive path');
      if (names.has(name)) throw new Error('Duplicate archive entry');
      names.add(name);
      if (entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod)) throw new Error('Unsupported archive entry');
      // Different ZIP consumers may trust different headers; reject ambiguous entries.
      const offset = entry.relativeOffsetOfLocalHeader;
      const rawName = (entry as yauzl.Entry & { fileNameRaw: Buffer }).fileNameRaw;
      if (!Number.isSafeInteger(offset) || offset < 0 || offset + 30 > data.length ||
          data.readUInt32LE(offset) !== 0x04034b50 ||
          data.readUInt16LE(offset + 6) !== entry.generalPurposeBitFlag ||
          data.readUInt16LE(offset + 8) !== entry.compressionMethod) {
        throw new Error('Invalid archive local header');
      }
      const nameLength = data.readUInt16LE(offset + 26);
      const extraLength = data.readUInt16LE(offset + 28);
      if (offset + 30 + nameLength + extraLength > data.length ||
          !data.subarray(offset + 30, offset + 30 + nameLength).equals(rawName)) {
        throw new Error('Archive header names do not match');
      }
      const unixMode = entry.versionMadeBy >> 8 === 3 ? entry.externalFileAttributes >>> 16 : 0;
      if ((unixMode & 0o170000) === 0o120000) throw new Error('Archive symbolic links are not allowed');
      const counter = budget.startEntry(depth);
      if (name.endsWith('/')) {
        if (entry.uncompressedSize !== 0 || entry.compressedSize !== 0) throw new Error('Archive directory contains data');
        continue;
      }
      const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
        archive.openReadStream(entry, (error, result) => { if (error) reject(error); else resolve(result); });
      });
      const chunks: Buffer[] = [];
      for await (const value of stream) {
        const chunk = Buffer.from(value as Uint8Array);
        counter.addBytes(chunk.length);
        chunks.push(chunk);
      }
      const content = Buffer.concat(chunks);
      if (/(^|\/)_rels\/[^/]+\.rels$/i.test(name)) relationships.push(content);
      const { inspectNestedArchive } = await import('./preview-nested-archive');
      await inspectNestedArchive(content, budget, depth + 1, name);
    }
    const office = [...names].some(name => /^(word\/document|xl\/workbook|ppt\/presentation)\.xml$/i.test(name));
    if (office) for (const content of relationships) inspectOfficeRelationships(content);
  } finally {
    archive.close();
  }
}

function inspectOfficeRelationships(data: Buffer): void {
  if (data.length > 1024 * 1024) throw new Error('Office relationship file is too large');
  const source = new TextDecoder('utf-8', { fatal: true }).decode(data);
  if (/<!\s*(?:doctype|entity)\b|<\?xml-stylesheet\b/i.test(source)) throw new Error('Unsafe Office relationship XML');
  let invalid = false;
  const parser = new DOMParser({ errorHandler: { warning: () => { invalid = true; }, error: () => { invalid = true; }, fatalError: () => { invalid = true; } } });
  const document = parser.parseFromString(source, 'application/xml');
  if (invalid || document.documentElement?.localName !== 'Relationships') throw new Error('Invalid Office relationship XML');
  const elements = document.getElementsByTagName('*');
  for (let index = 0; index < elements.length; index++) {
    const entry = elements.item(index);
    if (!entry || entry.localName !== 'Relationship') continue;
    const target = (entry.getAttribute('Target') ?? '').trim();
    const external = (entry.getAttribute('TargetMode') ?? '').trim().toLowerCase() === 'external';
    const scheme = /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//') || target.includes('\\');
    if (!external && !scheme) continue;
    const type = entry.getAttribute('Type') ?? '';
    const hyperlink = /^(?:http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships|http:\/\/purl\.oclc\.org\/ooxml\/officeDocument\/relationships)\/hyperlink$/.test(type);
    if (!external || !hyperlink || !/^(?:https?:|mailto:)/i.test(target)) throw new Error('External Office resource is not allowed');
  }
}
