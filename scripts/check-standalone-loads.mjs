import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function isInsideDir(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function listHashedStandaloneEntries(standaloneDir) {
  const modulesDir = path.join(standaloneDir, '.next', 'node_modules');
  if (!fs.existsSync(modulesDir)) return [];

  const entries = [];
  for (const entry of fs.readdirSync(modulesDir, { withFileTypes: true })) {
    if (entry.name.startsWith('@') && (entry.isDirectory() || entry.isSymbolicLink())) {
      const scopeDir = path.join(modulesDir, entry.name);
      if (fs.existsSync(scopeDir) && fs.statSync(scopeDir).isDirectory()) {
        for (const scoped of fs.readdirSync(scopeDir)) {
          entries.push(`${entry.name}/${scoped}`);
        }
        continue;
      }
    }
    entries.push(entry.name);
  }
  return entries.sort();
}

const PROBE_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');

const standaloneRoot = fs.realpathSync(process.argv[1]);
const entries = JSON.parse(process.argv[2]);
const baseDir = path.join(standaloneRoot, '.next', 'node_modules');

function isInside(base, target) {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertInside(label, targetPath) {
  const real = fs.realpathSync(targetPath);
  if (!isInside(standaloneRoot, real)) {
    throw new Error(label + ' resolved outside standalone: ' + real);
  }
  return real;
}

function readPackageJson(pkgDir) {
  return JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
}

function assertPackageEntry(label, entryPath) {
  const pkgPath = path.join(entryPath, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(label + ' missing package.json');
  }
  const realDir = assertInside(label, entryPath);
  return { realDir, pkg: readPackageJson(realDir) };
}

function loadCjsEntry(label, pkgDir, pkg) {
  const req = createRequire(path.join(pkgDir, 'package.json'));
  const resolved = req.resolve(pkgDir);
  assertInside(label + ' (resolved)', resolved);
  const before = new Set(Object.keys(require.cache));
  req(pkgDir);
  for (const cachedPath of Object.keys(require.cache)) {
    if (before.has(cachedPath)) continue;
    if (cachedPath.startsWith(standaloneRoot) || !cachedPath.includes('node_modules')) continue;
    throw new Error(label + ' loaded dependency outside standalone: ' + cachedPath);
  }
  if (pkg.name === 'discord.js') {
    const utilPath = req.resolve('@discordjs/util');
    assertInside(label + ' (@discordjs/util)', utilPath);
  }
}

async function loadEsmEntry(label, targetFile) {
  assertInside(label + ' (esm)', targetFile);
  await import(pathToFileURL(targetFile).href);
}

(async () => {
  const failures = [];
  for (const entry of entries) {
    const entryPath = path.join(baseDir, entry);
    try {
      const { realDir, pkg } = assertPackageEntry(entry, entryPath);
      if (pkg.name === 'pdfjs-dist') {
        await loadEsmEntry(entry + ' (main)', path.join(realDir, 'build', 'pdf.mjs'));
        await loadEsmEntry(entry + ' (legacy)', path.join(realDir, 'legacy', 'build', 'pdf.mjs'));
        continue;
      }
      if (pkg.name === 'shiki') {
        const entryFile = path.join(realDir, pkg.main || 'dist/index.mjs');
        await loadEsmEntry(entry, entryFile);
        const onigPath = path.resolve(realDir, '..', '@shikijs', 'engine-oniguruma', 'dist', 'index.mjs');
        if (!fs.existsSync(onigPath)) {
          throw new Error(entry + ' missing @shikijs/engine-oniguruma/dist/index.mjs at ' + onigPath);
        }
        assertInside(entry + ' (@shikijs/engine-oniguruma)', onigPath);
        continue;
      }
      if (pkg.name === 'ws') {
        loadCjsEntry(entry + ' (cjs)', realDir, pkg);
        await loadEsmEntry(entry + ' (esm)', path.join(realDir, 'wrapper.mjs'));
        continue;
      }
      if (pkg.type === 'module' || (pkg.main && pkg.main.endsWith('.mjs'))) {
        await loadEsmEntry(entry, path.join(realDir, pkg.main || 'index.mjs'));
        continue;
      }
      const req = createRequire(path.join(realDir, 'package.json'));
      const hasCjsMain = (() => {
        try {
          req.resolve(realDir);
          return true;
        } catch {
          return false;
        }
      })();
      if (hasCjsMain) {
        loadCjsEntry(entry, realDir, pkg);
      } else if (pkg.exports && typeof pkg.exports === 'object') {
        const dot = pkg.exports['.'];
        const esmRel = typeof dot === 'string' ? dot : dot && dot.import;
        if (typeof esmRel === 'string') {
          await loadEsmEntry(entry, path.join(realDir, esmRel));
        } else {
          throw new Error(entry + ' has no resolvable CJS or ESM entry');
        }
      } else {
        throw new Error(entry + ' has no resolvable entry');
      }
    } catch (err) {
      failures.push(entry + ': ' + (err && err.message ? err.message.split('\\n')[0] : String(err)));
    }
  }
  if (failures.length > 0) {
    console.error('[standalone-loads] Failed to load ' + failures.length + ' entry/entries:\\n' + failures.join('\\n'));
    process.exit(1);
  }
  console.log('[standalone-loads] Loaded ' + entries.length + ' hashed standalone entry/entries successfully.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;

/**
 * Verify that every hashed entry in `<standaloneDir>/.next/node_modules`
 * resolves strictly inside `standaloneDir` and actually loads in a detached
 * subprocess with `NODE_PATH` cleared and `cwd` set to a temp directory.
 */
export function checkStandaloneLoads(standaloneDir, { execPath = process.execPath } = {}) {
  if (!fs.existsSync(standaloneDir)) {
    throw new Error(`[standalone-loads] Missing standalone directory: ${standaloneDir}`);
  }
  const standaloneReal = fs.realpathSync(standaloneDir);
  const entries = listHashedStandaloneEntries(standaloneReal);
  if (entries.length === 0) {
    throw new Error(`[standalone-loads] No hashed entries found in ${path.join(standaloneReal, '.next', 'node_modules')}`);
  }

  // First ensure no hashed entry symlink points outside standaloneDir.
  const baseDir = path.join(standaloneReal, '.next', 'node_modules');
  for (const entry of entries) {
    const entryPath = path.join(baseDir, entry);
    if (!fs.existsSync(entryPath)) {
      throw new Error(`[standalone-loads] Broken entry: ${entry}`);
    }
    const real = fs.realpathSync(entryPath);
    if (!isInsideDir(standaloneReal, real)) {
      throw new Error(`[standalone-loads] Entry escapes standalone directory: ${entry} -> ${real}`);
    }
  }

  const env = { ...process.env };
  delete env.NODE_PATH;

  const result = spawnSync(
    execPath,
    ['-e', PROBE_SCRIPT, standaloneReal, JSON.stringify(entries)],
    {
      cwd: os.tmpdir(),
      env,
      encoding: 'utf8',
    },
  );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    throw new Error(`[standalone-loads] Load verification failed with exit code ${result.status ?? 'unknown'}`);
  }
  return entries;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const targetDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve('.next', 'standalone');
  try {
    checkStandaloneLoads(targetDir);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
