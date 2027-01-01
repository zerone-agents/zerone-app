import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const REQUIRED_NON_SHARP_BINARIES = [
  'node-pty/prebuilds/win32-x64/conpty.node',
  'node-pty/prebuilds/win32-x64/conpty_console_list.node',
  'node-pty/prebuilds/win32-x64/pty.node',
  'better-sqlite3/prebuilds/win32-x64.node',
];

function isNonEmptyFile(filePath) {
  try {
    const st = statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function resolveInside(baseDir, relativeTarget) {
  if (typeof relativeTarget !== 'string' || !relativeTarget.trim()) return null;
  const resolved = path.resolve(baseDir, relativeTarget);
  const rel = path.relative(baseDir, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolved;
}

function extractRequiredNodeTarget(wrapperPath) {
  if (!isNonEmptyFile(wrapperPath)) return null;
  const content = readFileSync(wrapperPath, 'utf8');
  const match = content.match(/require\s*\(\s*['"](\.[^'"]+\.node)['"]\s*\)/);
  return match ? match[1] : null;
}

function resolveSharpNodeEntry(sharpDir, pkg) {
  const candidates = [];
  const sharpExport = pkg?.exports && typeof pkg.exports === 'object' ? pkg.exports['./sharp.node'] : undefined;
  if (typeof sharpExport === 'string') {
    candidates.push(sharpExport);
  } else if (sharpExport && typeof sharpExport === 'object') {
    const candidate = sharpExport.node ?? sharpExport.require ?? sharpExport.default;
    if (typeof candidate === 'string') candidates.push(candidate);
  }
  if (candidates.length === 0 && typeof pkg?.main === 'string') {
    candidates.push(pkg.main);
  }
  if (candidates.length === 0) {
    if (isNonEmptyFile(path.join(sharpDir, 'index.cjs'))) candidates.push('./index.cjs');
    else if (isNonEmptyFile(path.join(sharpDir, 'index.js'))) candidates.push('./index.js');
    else if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      candidates.push(`./lib/sharp-win32-x64-${pkg.version.trim()}.node`);
    }
  }

  const entryRel = candidates[0];
  if (!entryRel) return { ok: false, reason: '@img/sharp-win32-x64/sharp.node (no entry declared)' };

  const entryPath = resolveInside(sharpDir, entryRel);
  if (!entryPath || !isNonEmptyFile(entryPath)) {
    return { ok: false, reason: `@img/sharp-win32-x64/${entryRel}` };
  }
  if (entryPath.endsWith('.node')) {
    return { ok: true, path: entryPath };
  }

  // Wrapper JS/CJS entry (e.g. @img/sharp-win32-x64@0.35.4 exports "./index.cjs"
  // which calls require('./lib/sharp-win32-x64-0.35.4.node')).
  const nodeRelFromWrapper = extractRequiredNodeTarget(entryPath);
  if (!nodeRelFromWrapper) {
    return { ok: false, reason: `@img/sharp-win32-x64/${entryRel} (unparseable .node require)` };
  }
  const nodePath = resolveInside(sharpDir, path.relative(sharpDir, path.resolve(path.dirname(entryPath), nodeRelFromWrapper)));
  if (!nodePath || !isNonEmptyFile(nodePath)) {
    const label = path.relative(sharpDir, path.resolve(path.dirname(entryPath), nodeRelFromWrapper));
    return { ok: false, reason: `@img/sharp-win32-x64/${label}` };
  }
  return { ok: true, path: nodePath };
}

function findMissingSharpFiles(appDir) {
  const missing = [];
  const sharpDir = path.join(appDir, 'node_modules/@img/sharp-win32-x64');
  const pkgPath = path.join(sharpDir, 'package.json');
  if (!isNonEmptyFile(pkgPath)) {
    missing.push('@img/sharp-win32-x64/package.json');
    return missing;
  }

  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  } catch {
    missing.push('@img/sharp-win32-x64/package.json (invalid JSON)');
    return missing;
  }

  const entry = resolveSharpNodeEntry(sharpDir, pkg);
  if (!entry.ok) {
    missing.push(entry.reason);
  }

  // @img/sharp-win32-x64 bundles or relies on libvips-42.dll and libvips-cpp-*.dll
  // alongside the .node binary (or in @img/sharp-libvips-win32-x64/lib when split).
  const candidateDllDirs = [path.join(sharpDir, 'lib')];
  if (pkg?.optionalDependencies?.['@img/sharp-libvips-win32-x64']) {
    candidateDllDirs.push(path.join(appDir, 'node_modules/@img/sharp-libvips-win32-x64/lib'));
  }

  const hasLibvips = candidateDllDirs.some((dir) => isNonEmptyFile(path.join(dir, 'libvips-42.dll')));
  if (!hasLibvips) {
    missing.push('@img/sharp-win32-x64/lib/libvips-42.dll');
  }

  const expectedCppDll = pkg?.version === '0.35.4' ? 'libvips-cpp-8.18.6.dll' : null;
  const hasLibvipsCpp = candidateDllDirs.some((dir) => {
    if (!existsSync(dir)) return false;
    if (expectedCppDll) return isNonEmptyFile(path.join(dir, expectedCppDll));
    return readdirSync(dir).some(
      (file) => /^libvips-cpp-.*\.dll$/i.test(file) && isNonEmptyFile(path.join(dir, file)),
    );
  });
  if (!hasLibvipsCpp) {
    missing.push(`@img/sharp-win32-x64/lib/${expectedCppDll ?? 'libvips-cpp-*.dll'}`);
  }

  return missing;
}

export function getMissingWin32X64Prebuilds(appDir) {
  const missing = REQUIRED_NON_SHARP_BINARIES.filter(
    (file) => !isNonEmptyFile(path.join(appDir, 'node_modules', file)),
  );
  missing.push(...findMissingSharpFiles(appDir));
  return missing;
}

export default function beforeBuild({ platform, arch, appDir }) {
  if (platform.nodeName !== 'win32' || arch !== 'x64') return true;

  // These packages ship native binaries copied by extraResources. Rebuilding
  // node-pty from source would require the optional MSVC Spectre libraries.
  const missing = getMissingWin32X64Prebuilds(appDir);
  if (missing.length > 0) {
    console.warn(`[before-build] Incomplete Windows x64 prebuilds (${missing.join(', ')}); falling back to npmRebuild.`);
    return true;
  }
  return false;
}
