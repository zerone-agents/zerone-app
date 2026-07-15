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
const forbiddenReferences = [
  ['/', 'zero', 'ne.png'].join(''),
  ['Zerone', 'Logo'].join(''),
  ...removedAssets,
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

    for (const reference of forbiddenReferences) {
      if (relativePath.includes(reference)) findings.push(`${relativePath}: path contains ${reference}`);
    }

    const content = readFileSync(absolutePath);
    if (content.includes(0)) continue;
    const source = content.toString('utf8');
    for (const reference of forbiddenReferences) {
      if (source.includes(reference)) findings.push(`${relativePath}: content contains ${reference}`);
    }
  }

  assert.deepEqual(findings, []);
});
