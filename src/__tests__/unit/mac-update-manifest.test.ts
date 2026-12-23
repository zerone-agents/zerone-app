import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { parse, stringify } from 'yaml';
import {
  ensureMacUpdateManifest,
  verifyMacUpdateManifest,
} from '../../../scripts/mac-update-manifest';

const tempDirs: string[] = [];

function makeReleaseDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zerone-mac-manifest-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createZip(releaseDir: string, name: string, extraEntry?: string): string {
  const stage = mkdtempSync(path.join(os.tmpdir(), 'zerone-mac-zip-'));
  tempDirs.push(stage);
  const appPath = path.join(stage, 'Zerone.app', 'Contents');
  mkdirSync(path.join(appPath, 'MacOS'), { recursive: true });
  writeFileSync(path.join(appPath, 'MacOS', 'Zerone'), 'binary');
  if (extraEntry) {
    const entryPath = path.join(stage, extraEntry);
    mkdirSync(path.dirname(entryPath), { recursive: true });
    writeFileSync(entryPath, 'pack-data');
  }
  const zipPath = path.join(releaseDir, name);
  execFileSync('zip', ['-q', '-r', zipPath, '.'], { cwd: stage });
  return zipPath;
}

function writeManifest(releaseDir: string, entries: Array<{ name: string; size?: number; sha512?: string }>) {
  const files = entries.map((entry) => {
    const filePath = path.join(releaseDir, entry.name);
    const data = readFileSync(filePath);
    return {
      url: entry.name,
      sha512: entry.sha512 ?? createHash('sha512').update(data).digest('base64'),
      size: entry.size ?? data.length,
    };
  });
  writeFileSync(path.join(releaseDir, 'latest-mac.yml'), stringify({
    version: '2.4.3',
    files,
    path: files[0].url,
    sha512: files[0].sha512,
    releaseDate: '2026-12-23T00:00:00.000Z',
  }));
}

describe('mac updater manifest checks', () => {
  it('writes Darwin minimumSystemVersion 22.0.0 without changing the release version', () => {
    const releaseDir = makeReleaseDir();
    const zip = createZip(releaseDir, 'Zerone-2.4.3-arm64.zip');
    writeManifest(releaseDir, [{ name: path.basename(zip) }]);

    assert.equal(ensureMacUpdateManifest(releaseDir), true);

    const manifest = parse(readFileSync(path.join(releaseDir, 'latest-mac.yml'), 'utf8')) as {
      version: string;
      minimumSystemVersion: string;
    };
    assert.equal(manifest.version, '2.4.3');
    assert.equal(manifest.minimumSystemVersion, '22.0.0');
  });

  it('accepts matching clean ZIP artifacts with a valid minimumSystemVersion', () => {
    const releaseDir = makeReleaseDir();
    const zip = createZip(releaseDir, 'Zerone-2.4.3-arm64.zip');
    writeManifest(releaseDir, [{ name: path.basename(zip) }]);
    ensureMacUpdateManifest(releaseDir);

    assert.doesNotThrow(() => verifyMacUpdateManifest(releaseDir));
  });

  it('rejects a manifest missing minimumSystemVersion or with wrong sha512/size', () => {
    const releaseDir = makeReleaseDir();
    const zip = createZip(releaseDir, 'Zerone-2.4.3-arm64.zip');
    writeManifest(releaseDir, [{ name: path.basename(zip) }]);

    assert.throws(() => verifyMacUpdateManifest(releaseDir), /minimumSystemVersion/);

    ensureMacUpdateManifest(releaseDir);
    writeManifest(releaseDir, [{ name: path.basename(zip), sha512: 'wrong' }]);
    // Re-apply the field while retaining the wrong hash by patching only minimumSystemVersion.
    const manifestPath = path.join(releaseDir, 'latest-mac.yml');
    const doc = parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    doc.minimumSystemVersion = '22.0.0';
    writeFileSync(manifestPath, stringify(doc));

    assert.throws(() => verifyMacUpdateManifest(releaseDir), /sha512/i);

    const cleanData = readFileSync(zip);
    writeManifest(releaseDir, [{ name: path.basename(zip), size: cleanData.length + 1 }]);
    const patched = parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    patched.minimumSystemVersion = '22.0.0';
    writeFileSync(manifestPath, stringify(patched));

    assert.throws(() => verifyMacUpdateManifest(releaseDir), /size/i);
  });

  it('rejects a ZIP that contains repository .git metadata', () => {
    const releaseDir = makeReleaseDir();
    const zip = createZip(
      releaseDir,
      'Zerone-2.4.3-arm64.zip',
      'Zerone.app/Contents/Resources/standalone/.git/objects/pack/pack-test.pack',
    );
    writeManifest(releaseDir, [{ name: path.basename(zip) }]);
    ensureMacUpdateManifest(releaseDir);

    assert.throws(() => verifyMacUpdateManifest(releaseDir), /\.git/);
  });
});
