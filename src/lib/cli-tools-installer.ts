import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import { isWindows } from './platform';
import type { CliToolDefinition } from '@/types';

const BIN_DIR = path.join(os.homedir(), '.yione', 'bin');

export interface InstallProgress {
  status: 'checking' | 'downloading' | 'extracting' | 'installing' | 'verifying' | 'done' | 'error';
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

function getDownloadUrl(tool: CliToolDefinition): { url: string; isZip: boolean } | null {
  if (!tool.bundled) return null;
  const resolved = resolvePlatformArch();
  if (!resolved) return null;

  const platformPaths = tool.bundled.platforms[resolved.platform as keyof typeof tool.bundled.platforms];
  if (!platformPaths) return null;

  const archivePath = platformPaths[resolved.arch as keyof typeof platformPaths];
  if (!archivePath) return null;

  const url = `${tool.bundled.cdnBase}/${tool.bundled.version}/${archivePath}`;
  const isZip = archivePath.endsWith('.zip');
  return { url, isZip };
}

async function downloadWithProgress(
  url: string,
  destPath: string,
  onProgress?: (progress: InstallProgress) => void,
): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Download failed: ${response.status} ${response.statusText}`);
  }

  const contentLength = response.body ? Number(response.headers.get('content-length') || 0) : 0;
  let downloaded = 0;

  const fileStream = fs.createWriteStream(destPath);
  const body = response.body;
  if (!body) {
    throw new Error('No response body');
  }

  const nodeReadable = Readable.fromWeb(body as never);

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

function extractArchive(archivePath: string, destDir: string, isZip: boolean): void {
  fs.mkdirSync(destDir, { recursive: true });
  if (isZip) {
    execSync(`unzip -o -q "${archivePath}" -d "${destDir}"`, { stdio: 'pipe' });
  } else {
    execSync(`tar -xzf "${archivePath}" -C "${destDir}"`, { stdio: 'pipe' });
  }
}

function findBinaryInDir(dir: string, binName: string): string | null {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isFile()) {
      const base = entry.name.replace(/\.(exe|cmd|bat)$/i, '');
      if (base === binName) return fullPath;
    }
    if (entry.isDirectory()) {
      const found = findBinaryInDir(fullPath, binName);
      if (found) return found;
    }
  }
  return null;
}

function verifyBinary(binPath: string): string | null {
  try {
    const out = execSync(`"${binPath}" --version`, {
      timeout: 10000,
      stdio: 'pipe',
      encoding: 'utf-8',
      ...(isWindows ? { shell: 'cmd' } : {}),
    });
    return out.trim().split('\n')[0] || null;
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
    if (currentVersion === tool.bundled.version) {
      return { installed: true, version: currentVersion, skipped: true };
    }

    onProgress?.({ status: 'checking' });

    const downloadInfo = getDownloadUrl(tool);
    if (!downloadInfo) {
      return { installed: false, version: null, skipped: false };
    }

    fs.mkdirSync(BIN_DIR, { recursive: true });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `yione-install-${tool.id}-`));
    try {
      const archiveExt = downloadInfo.isZip ? '.zip' : '.tar.gz';
      const archivePath = path.join(tmpDir, `${tool.id}${archiveExt}`);

      await downloadWithProgress(downloadInfo.url, archivePath, onProgress);

      onProgress?.({ status: 'extracting' });
      const extractDir = path.join(tmpDir, 'extracted');
      extractArchive(archivePath, extractDir, downloadInfo.isZip);

      onProgress?.({ status: 'installing' });
      const binName = tool.binNames[0];
      if (!binName) {
        return { installed: false, version: null, skipped: false };
      }

      const srcBinary = findBinaryInDir(extractDir, binName);
      if (!srcBinary) {
        onProgress?.({ status: 'error', error: `Binary "${binName}" not found in archive` });
        return { installed: false, version: null, skipped: false };
      }

      const destBinName = isWindows ? `${binName}.exe` : binName;
      const destBinPath = path.join(BIN_DIR, destBinName);
      fs.copyFileSync(srcBinary, destBinPath);

      if (!isWindows) {
        fs.chmodSync(destBinPath, 0o755);
      }

      onProgress?.({ status: 'verifying' });
      const verifiedVersion = verifyBinary(destBinPath);

      const versionFile = path.join(BIN_DIR, `.${tool.id}-version`);
      fs.writeFileSync(versionFile, tool.bundled.version, 'utf-8');

      onProgress?.({ status: 'done' });
      return { installed: true, version: verifiedVersion, skipped: false };
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    onProgress?.({ status: 'error', error: message });
    return { installed: false, version: null, skipped: false };
  }
}
