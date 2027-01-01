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

function readSharpNodeEntryRelative(sharpDir, pkg) {
  const sharpExport = pkg?.exports && typeof pkg.exports === 'object' ? pkg.exports['./sharp.node'] : undefined;
  if (typeof sharpExport === 'string') return sharpExport;
  if (sharpExport && typeof sharpExport === 'object') {
    const candidate = sharpExport.node ?? sharpExport.require ?? sharpExport.default;
    if (typeof candidate === 'string') return candidate;
  }
  if (typeof pkg?.main === 'string') {
    if (pkg.main.endsWith('.node')) return pkg.main;
    const entryPath = resolveInside(sharpDir, pkg.main);
    if (entryPath && isNonEmptyFile(entryPath)) {
      const content = readFileSync(entryPath, 'utf8');
      const match = content.match(/require\(['"](\.\/[^'"]+\.node)['"]\)/);
      if (match) return match[1];
    }
  }
  const indexPath = path.join(sharpDir, 'index.js');
  if (isNonEmptyFile(indexPath)) {
    const content = readFileSync(indexPath, 'utf8');
    const match = content.match(/require\(['"](\.\/[^'"]+\.node)['"]\)/);
    if (match) return match[1];
  }
  if (typeof pkg?.version === 'string' && pkg.version.trim()) {
    return `lib/sharp-win32-x64-${pkg.version.trim()}.node`;
  }
  return null;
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

  const nodeEntryRel = readSharpNodeEntryRelative(sharpDir, pkg);
  const nodeEntryPath = resolveInside(sharpDir, nodeEntryRel);
  if (!nodeEntryPath || !isNonEmptyFile(nodeEntryPath)) {
    missing.push(`@img/sharp-win32-x64/${nodeEntryRel ?? 'sharp.node'}`);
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
