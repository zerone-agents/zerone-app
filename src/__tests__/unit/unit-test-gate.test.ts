import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const packageJson = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8'),
) as { scripts: Record<string, string> };
const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
const unitJob = workflow.match(/^  unit:\n([\s\S]*?)(?=^  [a-z][a-z-]*:)/m);
const tsGlob = 'src/__tests__/unit/*.test.ts';
const tsxGlob = 'src/__tests__/unit/*.test.tsx';

test('local and CI unit gates include both TypeScript and TSX unit tests', () => {
  assert.ok(unitJob, 'unit CI job must exist');
  assert.ok(packageJson.scripts['test:unit']?.includes(tsGlob), 'local unit gate must include .test.ts');
  assert.ok(packageJson.scripts['test:unit']?.includes(tsxGlob), 'local unit gate must include .test.tsx');
  assert.ok(unitJob[1].includes(tsGlob), 'CI unit gate must include .test.ts');
  assert.ok(unitJob[1].includes(tsxGlob), 'CI unit gate must include .test.tsx');
});
