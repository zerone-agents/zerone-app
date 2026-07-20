import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('AppShell does not block page refresh while sessions are streaming', () => {
  const source = readFileSync('src/components/layout/AppShell.tsx', 'utf8');
  assert.doesNotMatch(source, /beforeunload/);
  assert.doesNotMatch(source, /BeforeUnloadEvent/);
});
