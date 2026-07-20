import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL('../../app/chat/page.tsx', import.meta.url), 'utf8');

test('New Chat derives send readiness from the provider bootstrap', () => {
  assert.match(source, /bootstrapDefaultProvider\(\)/);
  assert.doesNotMatch(source, /fetch\('\/api\/setup'\)/);
});
