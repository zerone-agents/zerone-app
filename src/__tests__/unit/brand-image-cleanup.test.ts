import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
const auditExclusions = new Set([
  'docs/superpowers/plans/2026-07-15-electron-logo-cleanup.md',
  'docs/superpowers/specs/2026-07-15-electron-logo-cleanup-design.md',
  'src/__tests__/unit/brand-image-cleanup.test.ts',
]);
const forbiddenBasenames = [
  ['zero', 'ne.png'].join(''),
  ['zero', 'ne.icns'].join(''),
  ['zero', 'ne-dark.icns'].join(''),
  ['zero', 'nelogo.tsx'].join(''),
];

test('removes former product artwork files', () => {
  for (const relativePath of removedAssets) {
    assert.equal(existsSync(join(root, relativePath)), false, relativePath);
  }
});

test('removes former product artwork references from the tracked retained tree', () => {
  const trackedPaths = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
  }).split('\0').filter(Boolean);
  const findings: string[] = [];

  for (const relativePath of trackedPaths) {
    const absolutePath = join(root, relativePath);
    if (auditExclusions.has(relativePath) || !existsSync(absolutePath)) continue;
    const normalizedPath = relativePath.toLowerCase();

    for (const basename of forbiddenBasenames) {
      if (normalizedPath.includes(basename)) findings.push(`${relativePath}: path contains ${basename}`);
    }

    const content = readFileSync(absolutePath);
    if (content.includes(0)) continue;
    const normalizedSource = content.toString('utf8').toLowerCase();
    for (const basename of forbiddenBasenames) {
      if (normalizedSource.includes(basename)) findings.push(`${relativePath}: content contains ${basename}`);
    }
  }

  assert.deepEqual(findings, []);
});
