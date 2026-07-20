import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import { isWindows } from './platform';
import type { CliToolDefinition } from '@/types';

const execFileAsync = promisify(execFile);

const BIN_DIR = path.join(os.homedir(), '.zerone', 'bin');

export interface InstallProgress {
  status: 'checking' | 'downloading' | 'installing' | 'verifying' | 'done' | 'skipped' | 'error';
  percent?: number;
  error?: string;
}

export interface EnsureResult {
  installed: boolean;
  version: string | null;
  skipped: boolean;
}

interface VersionManifest {
  version: string;
  files: Record<string, string>;
}

export async function getInstalledBundledVersion(toolId: string): Promise<string | null> {
  const versionFile = path.join(BIN_DIR, `.${toolId}-version`);
  try {
    const content = await fs.promises.readFile(versionFile, 'utf-8');
    return content.trim() || null;
  } catch {
    return null;
  }
}

export function isBundledTool(tool: CliToolDefinition): boolean {
  return tool.bundled != null;
}

function getPlatformArchKey(): string {
  const platform = isWindows ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  return `${platform}-${arch}`;
}

async function fetchVersionManifest(url: string): Promise<VersionManifest | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    return (await res.json()) as VersionManifest;
  } catch {
    return null;
  }
}

function resolveDownloadUrl(manifestUrl: string, fileName: string): string {
  const base = manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1);
  return `${base}${fileName}`;
}

async function downloadFile(
  url: string,
  destPath: string,
  onProgress?: (progress: InstallProgress) => void,
): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Download failed: ${response.status} ${response.statusText}`);
  }

  const contentLength = Number(response.headers.get('content-length') || 0);
  let downloaded = 0;

  if (!response.body) {
    throw new Error('No response body');
  }

  const fileStream = createWriteStream(destPath);
  const nodeReadable = Readable.fromWeb(response.body as never);

  nodeReadable.on('data', (chunk: Buffer) => {
    downloaded += chunk.length;
    if (contentLength > 0 && onProgress) {
      onProgress({
        status: 'downloading',
        percent: Math.round((downloaded / contentLength) * 100),
      });
    }
  });

  await pipeline(nodeReadable, fileStream);
}

async function verifyBinary(binPath: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binPath, ['--version'], {
      timeout: 10000,
    });
    const text = (stdout || stderr).trim();
    const match = text.split('\n')[0]?.match(/(\d+\.\d+[\w.-]*)/);
    return match ? match[1] : text.split('\n')[0]?.slice(0, 50) || null;
  } catch {
    return null;
  }
}

export async function ensureBundledTool(
  tool: CliToolDefinition,
  onProgress?: (progress: InstallProgress) => void,
): Promise<EnsureResult> {
  if (!tool.bundled) {
    return { installed: false, version: null, skipped: false };
  }

  const binName = isWindows ? `${tool.binNames[0]}.exe` : tool.binNames[0];
  const targetPath = path.join(BIN_DIR, binName);

  try {
    onProgress?.({ status: 'checking' });

    const manifest = await fetchVersionManifest(tool.bundled.versionJsonUrl);
    if (!manifest) {
      onProgress?.({ status: 'error', error: 'Failed to fetch version manifest' });
      return { installed: false, version: null, skipped: false };
    }

    const currentVersion = await getInstalledBundledVersion(tool.id);
    if (currentVersion === manifest.version && fs.existsSync(targetPath)) {
      onProgress?.({ status: 'skipped' });
      return { installed: true, version: currentVersion, skipped: true };
    }

    const platformKey = getPlatformArchKey();
    const fileName = manifest.files[platformKey];
    if (!fileName) {
      onProgress?.({ status: 'error', error: `No binary for ${platformKey}` });
      return { installed: false, version: null, skipped: false };
    }

    const downloadUrl = resolveDownloadUrl(tool.bundled.versionJsonUrl, fileName);

    fs.mkdirSync(BIN_DIR, { recursive: true });

    const tmpPath = path.join(BIN_DIR, `${binName}.tmp`);
    try {
      await downloadFile(downloadUrl, tmpPath, onProgress);

      onProgress?.({ status: 'installing' });

      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      fs.renameSync(tmpPath, targetPath);

      if (!isWindows) {
        fs.chmodSync(targetPath, 0o755);
      }

      onProgress?.({ status: 'verifying' });
      const verifiedVersion = await verifyBinary(targetPath);

      const versionFile = path.join(BIN_DIR, `.${tool.id}-version`);
      fs.writeFileSync(versionFile, manifest.version, 'utf-8');

      onProgress?.({ status: 'done' });
      return { installed: true, version: verifiedVersion, skipped: false };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* already moved */ }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    onProgress?.({ status: 'error', error: message });
    return { installed: false, version: null, skipped: false };
  }
}
