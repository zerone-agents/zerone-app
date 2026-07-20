import fs from 'fs';
import os from 'os';
import path from 'path';

export const isWindows = process.platform === 'win32';
export const isMac = process.platform === 'darwin';

function getNvmVersionBinDirs(): string[] {
  const home = os.homedir();
  const nvmDir = path.join(home, '.nvm', 'versions', 'node');
  const results: string[] = [];

  try {
    const versions = fs.readdirSync(nvmDir);
    for (const version of versions) {
      const binDir = path.join(nvmDir, version, 'bin');
      if (fs.existsSync(binDir)) results.push(binDir);
    }
  } catch {
    // nvm directory does not exist or cannot be read
  }

  return results;
}

/** Extra PATH directories to search for tools. */
export function getExtraPathDirs(): string[] {
  const home = os.homedir();
  if (isWindows) {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(home, '.zerone', 'bin'), path.join(home, '.local', 'bin'),
      path.join(home, '.bun', 'bin'), path.join(appData, 'npm'),
      path.join(localAppData, 'npm'), path.join(home, '.npm-global', 'bin'),
      path.join(home, '.nvm', 'current', 'bin'), ...getNvmVersionBinDirs(),
    ];
  }
  return [
    path.join(home, '.zerone', 'bin'), path.join(home, '.local', 'bin'),
    '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin',
    path.join(home, '.npm-global', 'bin'), path.join(home, '.nvm', 'current', 'bin'),
    ...getNvmVersionBinDirs(),
  ];
}

/** Build an expanded PATH string with extra directories, deduped and filtered. */
export function getExpandedPath(): string {
  const parts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const seen = new Set(parts);
  for (const directory of getExtraPathDirs()) {
    if (directory && !seen.has(directory)) {
      parts.push(directory);
      seen.add(directory);
    }
  }
  return parts.join(path.delimiter);
}
