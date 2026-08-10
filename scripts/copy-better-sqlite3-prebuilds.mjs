import fs from 'node:fs';
import path from 'node:path';

function findStandalonePackages(standaloneRoot) {
  const packageRoots = [
    path.join(standaloneRoot, 'node_modules'),
    path.join(standaloneRoot, '.next', 'node_modules'),
  ];
  const packages = [];

  for (const packageRoot of packageRoots) {
    if (!fs.existsSync(packageRoot)) continue;

    for (const entry of fs.readdirSync(packageRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('better-sqlite3')) continue;

      const packageDir = path.join(packageRoot, entry.name);
      if (fs.existsSync(path.join(packageDir, 'lib', 'binding.js'))) {
        packages.push(packageDir);
      }
    }
  }

  return packages;
}

export function copyBetterSqlite3Prebuilds(rootModules, standaloneRoot) {
  const sourcePrebuilds = path.join(rootModules, 'better-sqlite3', 'prebuilds');
  const standalonePackages = findStandalonePackages(standaloneRoot);

  if (standalonePackages.length === 0) return 0;
  if (!fs.existsSync(sourcePrebuilds)) {
    throw new Error(`better-sqlite3 prebuilds not found: ${sourcePrebuilds}`);
  }

  for (const packageDir of standalonePackages) {
    fs.cpSync(sourcePrebuilds, path.join(packageDir, 'prebuilds'), { recursive: true });
  }

  return standalonePackages.length;
}
