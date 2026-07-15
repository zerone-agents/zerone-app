import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const electronIcon = join(
  root,
  'node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns',
);

test('uses Electron artwork for macOS application icons', () => {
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
