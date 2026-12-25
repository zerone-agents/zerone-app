import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';

// electron-updater compares UpdateInfo.minimumSystemVersion with os.release(),
// which is the Darwin kernel release (22.x corresponds to macOS 13 Ventura).
export const MAC_UPDATE_MINIMUM_SYSTEM_VERSION = '22.0.0';

type ManifestFileEntry = {
  url: string;
  size?: number;
  sha512?: string;
};

type MacUpdateManifest = {
  minimumSystemVersion?: string;
  files?: ManifestFileEntry[];
} & Record<string, unknown>;

function manifestPathFor(releaseDir: string): string {
  return path.join(releaseDir, 'latest-mac.yml');
}

export function ensureMacUpdateManifest(releaseDir: string): boolean {
  const manifestPath = manifestPathFor(releaseDir);
  if (!existsSync(manifestPath)) return false;

  const manifest = parse(readFileSync(manifestPath, 'utf8')) as MacUpdateManifest;
  manifest.minimumSystemVersion = MAC_UPDATE_MINIMUM_SYSTEM_VERSION;
  writeFileSync(manifestPath, stringify(manifest));
  return true;
}

export function verifyMacUpdateManifest(releaseDir: string): void {
  const manifest = parse(readFileSync(manifestPathFor(releaseDir), 'utf8')) as MacUpdateManifest;
  if (manifest.minimumSystemVersion !== MAC_UPDATE_MINIMUM_SYSTEM_VERSION) {
    throw new Error(
      `latest-mac.yml minimumSystemVersion must be ${MAC_UPDATE_MINIMUM_SYSTEM_VERSION}, got ${manifest.minimumSystemVersion ?? 'missing'}`,
    );
  }

  const zipEntries = (manifest.files ?? []).filter((entry) => entry.url.endsWith('.zip'));
  if (zipEntries.length === 0) {
    throw new Error('latest-mac.yml must reference at least one ZIP artifact');
  }

  for (const entry of zipEntries) {
    const fileName = path.basename(entry.url);
    const zipPath = path.resolve(releaseDir, fileName);
    if (!existsSync(zipPath)) {
      throw new Error(`Referenced ZIP artifact does not exist: ${fileName}`);
    }

    const actualSize = statSync(zipPath).size;
    if (entry.size !== actualSize) {
      throw new Error(`${fileName} size mismatch: manifest=${entry.size}, actual=${actualSize}`);
    }

    const actualSha512 = createHash('sha512').update(readFileSync(zipPath)).digest('base64');
    if (entry.sha512 !== actualSha512) {
      throw new Error(`${fileName} sha512 mismatch`);
    }

    const listing = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
    const gitEntry = listing.split(/\r?\n/).find((line) => /(^|\/)\.git(\/|$)/.test(line));
    if (gitEntry) {
      throw new Error(`${fileName} contains Git metadata: ${gitEntry}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flagIndex = process.argv.indexOf('--release-dir');
  const releaseDir = flagIndex >= 0 ? process.argv[flagIndex + 1] : undefined;
  if (!releaseDir) {
    console.error('Usage: mac-update-manifest.ts --release-dir <dir>');
    process.exit(1);
  }
  if (ensureMacUpdateManifest(releaseDir)) {
    verifyMacUpdateManifest(releaseDir);
    console.log(`[manifest] Verified ${path.join(releaseDir, 'latest-mac.yml')} and referenced ZIP files`);
  }
}
