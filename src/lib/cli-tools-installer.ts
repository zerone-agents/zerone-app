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

const BIN_DIR = path.join(os.homedir(), '.yione', 'bin');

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

function resolvePlatformArch(): { platform: string; arch: string } | null {
  const platform = isWindows ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  return { platform, arch };
}

function getDownloadUrl(tool: CliToolDefinition): string | null {
  if (!tool.bundled) return null;
  const resolved = resolvePlatformArch();
  if (!resolved) return null;

  const platformPaths = tool.bundled.platforms[resolved.platform as keyof typeof tool.bundled.platforms];
  if (!platformPaths) return null;

  const fileName = platformPaths[resolved.arch as keyof typeof platformPaths];
  if (!fileName) return null;

  return `${tool.bundled.cdnBase}/${fileName}`;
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

  try {
    const currentVersion = await getInstalledBundledVersion(tool.id);
    const binName = isWindows ? `${tool.binNames[0]}.exe` : tool.binNames[0];
    const targetPath = path.join(BIN_DIR, binName);

    if (currentVersion === tool.bundled.version && fs.existsSync(targetPath)) {
      onProgress?.({ status: 'skipped' });
      return { installed: true, version: currentVersion, skipped: true };
    }

    onProgress?.({ status: 'checking' });

    const downloadUrl = getDownloadUrl(tool);
    if (!downloadUrl) {
      onProgress?.({ status: 'error', error: 'No download URL for current platform' });
      return { installed: false, version: null, skipped: false };
    }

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
      fs.writeFileSync(versionFile, tool.bundled.version, 'utf-8');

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
