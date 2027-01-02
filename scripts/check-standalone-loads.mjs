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

/**
 * Scan `.next/server` JS/MJS/CJS output for quoted Turbopack hashed external
 * package identifiers (e.g. `discord.js-90dd04cc1a88279b`,
 * `@zerone-agent/agent-sdk-fab0d674d6c84cca`) so removing an entire hashed
 * directory from `.next/node_modules` fails verification.
 */
export function listReferencedHashedEntries(standaloneDir) {
  const serverDir = path.join(standaloneDir, '.next', 'server');
  if (!fs.existsSync(serverDir)) return [];

  const refs = new Set();
  const pattern = /['"]((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+-[0-9a-f]{16})['"]/g;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!/\.(js|mjs|cjs)$/.test(entry.name)) continue;
      const content = fs.readFileSync(fullPath, 'utf8');
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(content)) !== null) {
        refs.add(match[1]);
      }
    }
  };
  walk(serverDir);
  return [...refs].sort();
}

function collectExpectedEntries(standaloneDir) {
  const present = listHashedStandaloneEntries(standaloneDir);
  const referenced = listReferencedHashedEntries(standaloneDir);
  return [...new Set([...present, ...referenced])].sort();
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

function resolveShikiPackageRoot(realDir, entryFile) {
  if (fs.existsSync(entryFile)) {
    const content = fs.readFileSync(entryFile, 'utf8');
    const reexport = content.match(/export\\s+\\*\\s+from\\s+['"]([^'"]+)['"]/);
    if (reexport && reexport[1].startsWith('.')) {
      const targetEntry = assertInside('shiki shim target', path.resolve(path.dirname(entryFile), reexport[1]));
      return path.dirname(path.dirname(targetEntry));
    }
  }
  return realDir;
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
        const shikiRoot = resolveShikiPackageRoot(realDir, entryFile);
        const onigPath = path.resolve(shikiRoot, '..', '@shikijs', 'engine-oniguruma', 'dist', 'index.mjs');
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

function remapInternalAbsoluteLinks(isolatedRoot, sourceRoot) {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(fullPath);
        if (!path.isAbsolute(rawTarget)) continue;

        let realTarget;
        try {
          realTarget = fs.realpathSync(rawTarget);
        } catch {
          continue;
        }
        // Only remap absolute links that genuinely point inside the source standalone dir.
        // External links are left untouched so the isolation check explicitly rejects them.
        if (!isInsideDir(sourceRoot, realTarget)) continue;

        const relFromSource = path.relative(sourceRoot, realTarget);
        const remappedTarget = path.join(isolatedRoot, relFromSource);
        fs.unlinkSync(fullPath);
        if (process.platform === 'win32') {
          const stat = fs.statSync(remappedTarget);
          if (stat.isDirectory()) {
            fs.symlinkSync(remappedTarget, fullPath, 'junction');
          } else {
            fs.cpSync(remappedTarget, fullPath, { dereference: true });
          }
        } else {
          const linkType = fs.statSync(remappedTarget).isDirectory() ? 'dir' : 'file';
          const relLink = path.relative(path.dirname(fullPath), remappedTarget);
          fs.symlinkSync(relLink, fullPath, linkType);
        }
        continue;
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      }
    }
  };
  walk(isolatedRoot);
}

/**
 * Copy `standaloneDir` to an isolated temp directory (so ESM resolution cannot
 * walk up into the repository's `node_modules`) and verify that every present
 * and server-referenced hashed entry in `.next/node_modules` resolves inside
 * the copy and loads cleanly with `NODE_PATH` cleared.
 */
export function checkStandaloneLoads(standaloneDir, { execPath = process.execPath } = {}) {
  if (!fs.existsSync(standaloneDir)) {
    throw new Error(`[standalone-loads] Missing standalone directory: ${standaloneDir}`);
  }
  const standaloneReal = fs.realpathSync(standaloneDir);
  const expectedEntries = collectExpectedEntries(standaloneReal);
  if (expectedEntries.length === 0) {
    throw new Error(`[standalone-loads] No hashed entries found in ${path.join(standaloneReal, '.next', 'node_modules')}`);
  }

  // First ensure no expected entry is missing or symlinked outside standaloneDir.
  const sourceBaseDir = path.join(standaloneReal, '.next', 'node_modules');
  const missingEntries = [];
  for (const entry of expectedEntries) {
    const entryPath = path.join(sourceBaseDir, entry);
    if (!fs.existsSync(entryPath)) {
      missingEntries.push(entry);
      continue;
    }
    const real = fs.realpathSync(entryPath);
    if (!isInsideDir(standaloneReal, real)) {
      throw new Error(`[standalone-loads] Entry escapes standalone directory: ${entry} -> ${real}`);
    }
  }
  if (missingEntries.length > 0) {
    throw new Error(
      `[standalone-loads] Missing ${missingEntries.length} referenced hashed entry/entries in .next/node_modules: ${missingEntries.join(', ')}`,
    );
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-probe-'));
  const isolatedDir = path.join(tempRoot, 'standalone');
  try {
    fs.cpSync(standaloneReal, isolatedDir, {
      recursive: true,
      verbatimSymlinks: true,
    });

    const isolatedReal = fs.realpathSync(isolatedDir);
    remapInternalAbsoluteLinks(isolatedReal, standaloneReal);

    const isolatedBaseDir = path.join(isolatedReal, '.next', 'node_modules');
    for (const entry of expectedEntries) {
      const entryPath = path.join(isolatedBaseDir, entry);
      if (!fs.existsSync(entryPath)) {
        throw new Error(`[standalone-loads] Entry broken after isolating standalone copy: ${entry}`);
      }
      const real = fs.realpathSync(entryPath);
      if (!isInsideDir(isolatedReal, real)) {
        throw new Error(`[standalone-loads] Entry escapes isolated standalone copy: ${entry} -> ${real}`);
      }
    }

    const env = { ...process.env };
    delete env.NODE_PATH;

    const result = spawnSync(
      execPath,
      ['-e', PROBE_SCRIPT, isolatedReal, JSON.stringify(expectedEntries)],
      {
        cwd: isolatedReal,
        env,
        encoding: 'utf8',
      },
    );
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.status !== 0) {
      throw new Error(`[standalone-loads] Load verification failed with exit code ${result.status ?? 'unknown'}`);
    }
    return expectedEntries;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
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
