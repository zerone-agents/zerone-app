import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('AlertDialogContent preserves Radix description associations', () => {
  const source = readFileSync(new URL('../../components/ui/alert-dialog.tsx', import.meta.url), 'utf8');

  assert.doesNotMatch(source, /aria-describedby=\{undefined\}/);
});
