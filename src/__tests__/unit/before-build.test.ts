import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import beforeBuild, { getMissingWin32X64Prebuilds } from '../../../scripts/before-build.mjs';

function writeFile(filePath: string, content: string | Buffer = 'binary') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function createFixture(options?: {
  sharpPkg?: Record<string, unknown> | null;
  sharpNodeFile?: string | null;
  sharpIndexJs?: string | null;
  libvips?: boolean;
  libvipsCpp?: string | null;
  skipBinary?: string;
  emptyFile?: string;
}) {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-before-build-'));
  const nm = path.join(appDir, 'node_modules');

  const baseBins = [
    'node-pty/prebuilds/win32-x64/conpty.node',
    'node-pty/prebuilds/win32-x64/conpty_console_list.node',
    'node-pty/prebuilds/win32-x64/pty.node',
    'better-sqlite3/prebuilds/win32-x64.node',
  ];
  for (const bin of baseBins) {
    if (options?.skipBinary === bin) continue;
    writeFile(path.join(nm, bin), options?.emptyFile === bin ? '' : 'bin');
  }

  const sharpDir = path.join(nm, '@img/sharp-win32-x64');
  const sharpPkg = options?.sharpPkg === undefined
    ? {
        name: '@img/sharp-win32-x64',
        version: '0.35.4',
        exports: { './sharp.node': './lib/sharp-win32-x64-0.35.4.node' },
      }
    : options.sharpPkg;
  if (sharpPkg !== null) {
    writeFile(path.join(sharpDir, 'package.json'), JSON.stringify(sharpPkg));
  }

  if (options?.sharpIndexJs) {
    writeFile(path.join(sharpDir, 'index.js'), options.sharpIndexJs);
  }

  const sharpNodeFile = options?.sharpNodeFile === undefined
    ? 'lib/sharp-win32-x64-0.35.4.node'
    : options.sharpNodeFile;
  if (sharpNodeFile) {
    writeFile(path.join(sharpDir, sharpNodeFile), options?.emptyFile === sharpNodeFile ? '' : 'node');
  }

  if (options?.libvips !== false) {
    writeFile(path.join(sharpDir, 'lib/libvips-42.dll'), options?.emptyFile === 'libvips-42.dll' ? '' : 'dll');
  }

  const libvipsCpp = options?.libvipsCpp === undefined ? 'libvips-cpp-8.18.6.dll' : options.libvipsCpp;
  if (libvipsCpp) {
    writeFile(path.join(sharpDir, 'lib', libvipsCpp), options?.emptyFile === libvipsCpp ? '' : 'dll');
  }

  return appDir;
}

const winX64 = { platform: { nodeName: 'win32' }, arch: 'x64' };

test('returns true (keep rebuild) on non-target platforms', () => {
  const appDir = createFixture();
  try {
    assert.equal(beforeBuild({ platform: { nodeName: 'darwin' }, arch: 'arm64', appDir }), true);
    assert.equal(beforeBuild({ platform: { nodeName: 'win32' }, arch: 'arm64', appDir }), true);
    assert.equal(beforeBuild({ platform: { nodeName: 'linux' }, arch: 'x64', appDir }), true);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('returns false (skip rebuild) when all win32-x64 prebuilds and sharp 0.35.4 files are complete', () => {
  const appDir = createFixture();
  try {
    assert.deepEqual(getMissingWin32X64Prebuilds(appDir), []);
    assert.equal(beforeBuild({ ...winX64, appDir }), false);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('returns true (fallback to rebuild) when libvips-42.dll is missing', () => {
  const appDir = createFixture({ libvips: false });
  try {
    const missing = getMissingWin32X64Prebuilds(appDir);
    assert.ok(missing.some((f) => f.includes('libvips-42.dll')));
    assert.equal(beforeBuild({ ...winX64, appDir }), true);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('returns true (fallback to rebuild) when libvips-cpp-8.18.6.dll is missing', () => {
  const appDir = createFixture({ libvipsCpp: null });
  try {
    const missing = getMissingWin32X64Prebuilds(appDir);
    assert.ok(missing.some((f) => f.includes('libvips-cpp-8.18.6.dll')));
    assert.equal(beforeBuild({ ...winX64, appDir }), true);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('returns true (fallback to rebuild) when sharp .node has wrong filename', () => {
  const appDir = createFixture({ sharpNodeFile: 'lib/wrong-name.node' });
  try {
    const missing = getMissingWin32X64Prebuilds(appDir);
    assert.ok(missing.some((f) => f.includes('sharp-win32-x64-0.35.4.node')));
    assert.equal(beforeBuild({ ...winX64, appDir }), true);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('checks entry file declared via index.js require when exports field is absent', () => {
  const appDir = createFixture({
    sharpPkg: { name: '@img/sharp-win32-x64', version: '0.35.4' },
    sharpIndexJs: "module.exports = require('./lib/sharp-win32-x64-0.35.4.node');\n",
    sharpNodeFile: 'lib/sharp-win32-x64.node',
  });
  try {
    assert.equal(beforeBuild({ ...winX64, appDir }), true);
    writeFile(path.join(appDir, 'node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64-0.35.4.node'), 'node');
    assert.equal(beforeBuild({ ...winX64, appDir }), false);
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('returns true when sharp package.json is missing or required DLL is empty', () => {
  const noPkgDir = createFixture({ sharpPkg: null });
  const emptyDllDir = createFixture({ emptyFile: 'libvips-42.dll' });
  try {
    assert.equal(beforeBuild({ ...winX64, appDir: noPkgDir }), true);
    assert.equal(beforeBuild({ ...winX64, appDir: emptyDllDir }), true);
  } finally {
    fs.rmSync(noPkgDir, { recursive: true, force: true });
    fs.rmSync(emptyDllDir, { recursive: true, force: true });
  }
});
