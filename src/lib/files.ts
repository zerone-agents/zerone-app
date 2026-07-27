import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import mammoth from 'mammoth';
import type { FileTreeNode, FilePreview } from '@/types';

const IGNORED_NAMES = new Set([
  '.git',
  '.worktrees',
  '.next',
  '__pycache__',
  '.cache',
  '.turbo',
  '.output',
  '.DS_Store',
  'node_modules',
  'vendor',
  'dist',
  'build',
  '.pytest_cache',
]);

/** Hard size cap for preview/edit. Files above this cannot be loaded into
 *  the renderer — they would OOM the JSON parse + CodeMirror/Markdown tree. */
export const FILE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024; // 10 MB

/** Thrown by readFilePreview when the file exceeds FILE_PREVIEW_MAX_BYTES.
 *  API routes translate this into a 413 response so the client can decide
 *  whether to offer a "force load" path (edit) or just give up (preview). */
export class FileTooLargeError extends Error {
  readonly sizeBytes: number;
  readonly limitBytes: number;
  constructor(sizeBytes: number, limitBytes: number = FILE_PREVIEW_MAX_BYTES) {
    const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(1);
    const limitMB = (limitBytes / (1024 * 1024)).toFixed(0);
    super(`File too large (${sizeMB}MB). Preview limit is ${limitMB}MB.`);
    this.name = 'FileTooLargeError';
    this.sizeBytes = sizeBytes;
    this.limitBytes = limitBytes;
  }
}

const LANGUAGE_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  c: 'c',
  cpp: 'cpp',
  h: 'c',
  hpp: 'cpp',
  cs: 'csharp',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  xml: 'xml',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  md: 'markdown',
  mdx: 'markdown',
  sql: 'sql',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'fish',
  ps1: 'powershell',
  dockerfile: 'dockerfile',
  graphql: 'graphql',
  gql: 'graphql',
  vue: 'vue',
  svelte: 'svelte',
  prisma: 'prisma',
  env: 'dotenv',
  lua: 'lua',
  r: 'r',
  php: 'php',
  dart: 'dart',
  zig: 'zig',
};

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']);
const PDF_EXTENSIONS = new Set(['pdf']);
const DOCX_EXTENSIONS = new Set(['docx']);

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'mdx', 'rst', 'adoc',
  'json', 'jsonc', 'json5',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'xml', 'html', 'htm', 'xhtml', 'css', 'scss', 'less', 'sass',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
  'py', 'pyw', 'rb', 'rs', 'go', 'java', 'kt', 'kts',
  'c', 'cpp', 'h', 'hpp', 'cs', 'swift', 'zig',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
  'sql', 'graphql', 'gql',
  'vue', 'svelte', 'astro',
  'prisma', 'graphqls',
  'env', 'gitignore', 'dockerignore', 'editorconfig',
  'dockerfile', 'makefile', 'cmake',
  'lua', 'r', 'php', 'dart',
  'log', 'csv', 'tsv',
  'lock', 'org',
  'proto', 'tf', 'hcl',
  'dockerignore', 'npmrc', 'babelrc', 'eslintrc', 'prettierrc',
  'gradle', 'properties',
  'plist', 'svg',
  'patch', 'diff',
  ...Object.keys(LANGUAGE_MAP),
]);

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

const HTML_IMG_SRC_RE = /<img[^\u003e]+src=["']([^"']+)["'][^\u003e]*>/gi;
const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isExternalUrl(href: string): boolean {
  return PROTOCOL_RE.test(href);
}

export function isHtmlFile(filePath: string): boolean {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  return ext === 'html' || ext === 'htm';
}

export function getFileLanguage(ext: string): string {
  const normalized = ext.replace(/^\./, '').toLowerCase();
  return LANGUAGE_MAP[normalized] || 'plaintext';
}

export function isPathSafe(basePath: string, targetPath: string): boolean {
  const resolvedBase = path.resolve(basePath);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget.startsWith(resolvedBase + path.sep) || resolvedTarget === resolvedBase;
}

/**
 * Check if a path is a filesystem root (e.g., `/`, `C:\`, `D:\`).
 * Used to prevent using root as a baseDir for file browsing.
 */
export function isRootPath(p: string): boolean {
  const resolved = path.resolve(p);
  return resolved === path.parse(resolved).root;
}

export async function scanDirectory(dir: string, depth: number = 3): Promise<FileTreeNode[]> {
  const resolvedDir = path.resolve(dir);

  try {
    await fs.access(resolvedDir);
  } catch {
    return [];
  }

  return scanDirectoryRecursive(resolvedDir, depth);
}

async function scanDirectoryRecursive(dir: string, depth: number): Promise<FileTreeNode[]> {
  if (depth <= 0) return [];

  let entries: import('fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const nodes: FileTreeNode[] = [];

  // Sort: directories first, then files, both alphabetically
  const isDirectoryLike = (entry: import('fs').Dirent) => entry.isDirectory() || entry.isSymbolicLink();
  const sorted = entries.sort((a, b) => {
    if (isDirectoryLike(a) && !isDirectoryLike(b)) return -1;
    if (!isDirectoryLike(a) && isDirectoryLike(b)) return 1;
    return a.name.localeCompare(b.name);
  });

  for (const entry of sorted) {
    const fullPath = path.join(dir, entry.name);

    if (IGNORED_NAMES.has(entry.name)) continue;

    const isSymlink = entry.isSymbolicLink();
    let isDirectory = entry.isDirectory();
    if (isSymlink) {
      try {
        isDirectory = (await fs.stat(fullPath)).isDirectory();
      } catch {
        // Keep broken links out of the tree, matching inaccessible files.
        continue;
      }
    }

    if (isDirectory) {
      const children = await scanDirectoryRecursive(fullPath, depth - 1);
      nodes.push({
        name: entry.name,
        path: fullPath,
        type: 'directory',
        children,
        loaded: depth - 1 > 0,
        ...(isSymlink ? { isSymlink: true } : {}),
      });
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).replace(/^\./, '');
      let size: number | undefined;
      try {
        const stat = await fs.stat(fullPath);
        size = stat.size;
      } catch {
        // Skip files we can't stat
      }

      nodes.push({
        name: entry.name,
        path: fullPath,
        type: 'file',
        size,
        extension: ext || undefined,
      });
    }
  }

  return nodes;
}

export function isImageFile(filePath: string): boolean {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

export function isPdfFile(filePath: string): boolean {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  return PDF_EXTENSIONS.has(ext);
}

export function isDocxFile(filePath: string): boolean {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  return DOCX_EXTENSIONS.has(ext);
}

export async function readDocxFile(filePath: string): Promise<{ content: string }> {
  const resolvedPath = path.resolve(filePath);

  try {
    await fs.access(resolvedPath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  const buffer = await fs.readFile(resolvedPath);
  const result = await mammoth.convertToHtml({ buffer });

  return { content: result.value };
}

export function isTextFile(filePath: string): boolean {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  const name = path.basename(filePath).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return true;
  const TEXT_FILENAMES = new Set([
    'dockerfile', 'makefile', 'rakefile', 'gemfile', 'procfile',
    'vagrantfile', 'jenkinsfile', 'brewfile', 'podfile', 'fastfile',
    'cmakelists.txt', 'makefile.am', 'configure.ac', 'readme',
    'license', 'copying', 'authors', 'contributors', 'changelog',
    '.gitignore', '.dockerignore', '.npmrc', '.babelrc', '.eslintrc',
    '.prettierrc', '.editorconfig', '.env', '.env.local', '.env.production',
    '.gitattributes', '.gitmodules',
  ]);
  return TEXT_FILENAMES.has(name);
}

export function getImageMimeType(filePath: string): string {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  return IMAGE_MIME_TYPES[ext] || 'application/octet-stream';
}

export async function readImageFile(filePath: string): Promise<{ mimeType: string; data: string }> {
  const resolvedPath = path.resolve(filePath);

  try {
    await fs.access(resolvedPath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  const buffer = await fs.readFile(resolvedPath);
  const mimeType = getImageMimeType(resolvedPath);
  const data = buffer.toString('base64');

  return { mimeType, data };
}

export async function readPdfFile(filePath: string): Promise<{ mimeType: string; data: string }> {
  const resolvedPath = path.resolve(filePath);

  try {
    await fs.access(resolvedPath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  const buffer = await fs.readFile(resolvedPath);
  const data = buffer.toString('base64');

  return { mimeType: 'application/pdf', data };
}

export function getUnsupportedPreview(filePath: string): FilePreview {
  const resolvedPath = path.resolve(filePath);
  return {
    path: resolvedPath,
    type: 'unsupported',
  };
}

/**
 * Read a text file for preview/edit.
 *
 * @param maxLines  Truncate to the first N lines. 0 means no truncation.
 *                  Negative values are treated as 0.
 * @param maxSizeBytes  Hard byte cap. Files larger than this throw
 *                      FileTooLargeError before any read/split work happens.
 *                      Set to Infinity (or 0) to disable.
 */
export async function readFilePreview(
  filePath: string,
  maxLines: number = 0,
  maxSizeBytes: number = FILE_PREVIEW_MAX_BYTES,
): Promise<FilePreview> {
  const resolvedPath = path.resolve(filePath);

  try {
    await fs.access(resolvedPath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  if (maxSizeBytes > 0 && stat.size > maxSizeBytes) {
    throw new FileTooLargeError(stat.size, maxSizeBytes);
  }

  // Read the file content, limiting to maxLines (0 = no limit).
  const content = await fs.readFile(resolvedPath, 'utf-8');
  const limit = Math.max(0, maxLines);
  const truncated = limit > 0 ? content.split('\n').slice(0, limit).join('\n') : content;

  const ext = path.extname(resolvedPath).replace(/^\./, '');
  const language = getFileLanguage(ext);

  return {
    path: resolvedPath,
    type: 'text',
    content: truncated,
    language,
    line_count: content.split('\n').length,
  };
}

export async function readHtmlPreview(
  filePath: string,
  baseDir?: string,
  maxImageBytes: number = FILE_PREVIEW_MAX_BYTES,
): Promise<FilePreview> {
  const resolvedPath = path.resolve(filePath);

  try {
    await fs.access(resolvedPath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  const content = await fs.readFile(resolvedPath, 'utf-8');
  const dir = path.dirname(resolvedPath);
  let html = content;

  const matches = [...html.matchAll(HTML_IMG_SRC_RE)];
  for (const match of matches) {
    const fullTag = match[0];
    const src = match[1];
    if (!src || isExternalUrl(src) || src.startsWith('data:')) continue;

    const ext = path.extname(src).replace(/^\./, '').toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) continue;

    const imagePath = path.resolve(dir, src);
    const safeBase = baseDir ? path.resolve(baseDir) : os.homedir();
    if (!isPathSafe(safeBase, imagePath)) continue;

    try {
      const imageStat = await fs.stat(imagePath);
      if (!imageStat.isFile()) continue;
      if (maxImageBytes > 0 && imageStat.size > maxImageBytes) continue;

      const buffer = await fs.readFile(imagePath);
      const mimeType = getImageMimeType(imagePath);
      const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
      const escapedSrc = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const srcAttrPattern = new RegExp(`src=(["'])${escapedSrc}\\1`);
      const newTag = fullTag.replace(srcAttrPattern, `src=$1${dataUrl}`);
      html = html.replace(fullTag, newTag);
    } catch {
      // Preserve original src on any read failure.
    }
  }

  return {
    path: resolvedPath,
    type: 'text',
    content: html,
    language: 'html',
    line_count: content.split('\n').length,
  };
}

export async function writeFileContent(filePath: string, content: string): Promise<void> {
  const resolvedPath = path.resolve(filePath);

  try {
    await fs.access(resolvedPath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`);
  }

  await fs.writeFile(resolvedPath, content, 'utf-8');
}
