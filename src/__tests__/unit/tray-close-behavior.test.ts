import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const mainSource = readFileSync(join(root, 'electron/main.ts'), 'utf8');
const generalSource = readFileSync(join(root, 'src/components/settings/GeneralSection.tsx'), 'utf8');

test('always hides the application window to the tray on close', () => {
  assert.match(mainSource, /mainWindow\.on\('close', \(e\) => \{[\s\S]*?e\.preventDefault\(\);[\s\S]*?mainWindow\?\.hide\(\);/);
  assert.doesNotMatch(mainSource, /closeBehavior/);
});

test('does not expose a configurable close behavior in settings', () => {
  assert.doesNotMatch(generalSource, /settings\.closeBehavior/);
  assert.doesNotMatch(generalSource, /getCloseBehavior/);
});
