import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const mainSource = readFileSync(join(root, 'electron/main.ts'), 'utf8');
const electronIcon = join(
  root,
  'node_modules/electron/dist/Electron.app/Contents/Resources/electron.icns',
);

test('does not fall back to Electron artwork for macOS application icons', {
  skip: process.platform !== 'darwin',
}, () => {
  const electronArtwork = readFileSync(electronIcon);
  assert.notDeepEqual(readFileSync(join(root, 'build/icon.icns')), electronArtwork);
  assert.notDeepEqual(readFileSync(join(root, 'build/icon-dark.icns')), electronArtwork);
});

test('keeps every configured platform and tray icon asset', () => {
  const required = [
    'build/icon.svg',
    'build/icon.png',
    'build/icon.ico',
    'build/icon.icon/icon.json',
    'build/icon.icon/Assets/icon-foreground.svg',
    'build/icon.icon/Assets/icon-foreground.png',
    'build/icon-tray.svg',
    'build/icon-template.png',
    'build/icon-template@2x.png',
    'build/icon-tray.png',
  ];

  for (const relativePath of required) {
    assert.equal(existsSync(join(root, relativePath)), true, relativePath);
  }
});

test('uses the layered Icon Composer format for macOS', () => {
  const icon = JSON.parse(readFileSync(join(root, 'build/icon.icon/icon.json'), 'utf8'));
  assert.equal(
    icon.fill['automatic-gradient'],
    'extended-srgb:0.85098,0.43529,0.30980,1.00000',
  );
  assert.equal(icon.groups[0].layers[0]['image-name'], 'icon-foreground.png');
  assert.equal(icon.groups[0].layers[0].position.scale, 1);
});

test('keeps the shared Zerone Hub artwork as the icon source', () => {
  const source = readFileSync(join(root, 'build/icon.svg'), 'utf8');
  assert.match(source, /fill="#D96F4F"/);
  assert.match(source, /points="27,40 31,44 51,24 47,20"/);
  assert.match(source, /circle cx="29" cy="42" r="5"/);
});

test('keeps the tray mark enlarged to the menu bar canvas', () => {
  const source = readFileSync(join(root, 'build/icon-tray.svg'), 'utf8');
  assert.match(source, /viewBox="8 6\.469 49 49"/);
});

test('renders the macOS tray icon at a visually balanced size', () => {
  assert.match(
    mainSource,
    /process\.platform === 'darwin'[\s\S]*?nativeImage\.createFromPath\(iconPath\);/,
  );
  assert.doesNotMatch(
    mainSource,
    /process\.platform === 'darwin'[\s\S]*?resize\(\{ width: 20, height: 20 \}\)/,
  );
});

function readPngSize(relativePath: string) {
  const image = readFileSync(join(root, relativePath));
  assert.deepEqual(image.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
}

test('keeps PNG application and tray assets at their required dimensions', () => {
  assert.deepEqual(readPngSize('build/icon.png'), { width: 1024, height: 1024 });
  assert.deepEqual(readPngSize('build/icon.icon/Assets/icon-foreground.png'), {
    width: 1024,
    height: 1024,
  });
  assert.deepEqual(readPngSize('build/icon-template.png'), { width: 20, height: 20 });
  assert.deepEqual(readPngSize('build/icon-template@2x.png'), { width: 40, height: 40 });
  assert.deepEqual(readPngSize('build/icon-tray.png'), { width: 32, height: 32 });
});

test('packages both macOS tray scale representations', () => {
  const builderConfig = readFileSync(join(root, 'electron-builder.yml'), 'utf8');
  assert.match(builderConfig, /- "icon-template\.\*"/);
  assert.match(builderConfig, /- "icon-template@2x\.\*"/);
});

test('keeps the Windows application icon in ICO format', () => {
  const icon = readFileSync(join(root, 'build/icon.ico'));
  assert.deepEqual(icon.subarray(0, 4), Buffer.from([0, 0, 1, 0]));
  assert.ok(icon.readUInt16LE(4) > 0, 'ICO must contain at least one image');
});

test('keeps the fallback macOS icons in ICNS format', () => {
  for (const relativePath of ['build/icon.icns', 'build/icon-dark.icns']) {
    assert.equal(readFileSync(join(root, relativePath)).subarray(0, 4).toString('ascii'), 'icns');
  }
});
