import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const electronIcon = join(
  root,
  'node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns',
);

test('uses Electron artwork for macOS application icons', { skip: process.platform !== 'darwin' }, () => {
  const expected = readFileSync(electronIcon);
  assert.deepEqual(readFileSync(join(root, 'build/icon.icns')), expected);
  assert.deepEqual(readFileSync(join(root, 'build/icon-dark.icns')), expected);
});

test('keeps every configured platform and tray icon asset', () => {
  const required = [
    'build/icon.png',
    'build/icon.ico',
    'build/icon.icon/icon.json',
    'build/icon.icon/Assets/icon.png',
    'build/icon-template.png',
    'build/icon-tray.png',
  ];

  for (const relativePath of required) {
    assert.equal(existsSync(join(root, relativePath)), true, relativePath);
  }
});

test('uses the same Electron PNG in the icon composer asset', () => {
  assert.deepEqual(
    readFileSync(join(root, 'build/icon.icon/Assets/icon.png')),
    readFileSync(join(root, 'build/icon.png')),
  );
});

function readPngSize(relativePath: string) {
  const image = readFileSync(join(root, relativePath));
  assert.deepEqual(image.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
}

test('keeps PNG application and tray assets at their required dimensions', () => {
  assert.deepEqual(readPngSize('build/icon.png'), { width: 1024, height: 1024 });
  assert.deepEqual(readPngSize('build/icon.icon/Assets/icon.png'), { width: 1024, height: 1024 });
  assert.deepEqual(readPngSize('build/icon-template.png'), { width: 32, height: 32 });
  assert.deepEqual(readPngSize('build/icon-tray.png'), { width: 32, height: 32 });
});

test('keeps the Windows application icon in ICO format', () => {
  const icon = readFileSync(join(root, 'build/icon.ico'));
  assert.deepEqual(icon.subarray(0, 4), Buffer.from([0, 0, 1, 0]));
  assert.ok(icon.readUInt16LE(4) > 0, 'ICO must contain at least one image');
});
