import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const removedAssets = [
  'public/zerone.png',
  'public/Zerone.icns',
  'public/Zerone-dark.icns',
  'src/components/chat/ZeroneLogo.tsx',
];
const uiSources = [
  'src/components/chat/ChatEmptyState.tsx',
  'src/components/chat/MessageList.tsx',
  'src/components/settings/AboutSection.tsx',
];

test('removes former product artwork files', () => {
  for (const relativePath of removedAssets) {
    assert.equal(existsSync(join(root, relativePath)), false, relativePath);
  }
});

test('removes former product artwork from UI sources', () => {
  for (const relativePath of uiSources) {
    const source = readFileSync(join(root, relativePath), 'utf8');
    assert.equal(source.includes('/zerone.png'), false, relativePath);
    assert.equal(source.includes('ZeroneLogo'), false, relativePath);
  }
});
