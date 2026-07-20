import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const routeSource = readFileSync(
  new URL('../../app/api/files/watch-dir/route.ts', import.meta.url),
  'utf8',
);

test('watch-dir route does not emit routine debug logs', () => {
  assert.doesNotMatch(routeSource, /\[watch-dir\]/);
});
