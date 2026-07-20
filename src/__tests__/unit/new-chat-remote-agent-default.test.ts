import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL('../../app/chat/page.tsx', import.meta.url), 'utf8');

test('persists the remote default Agent instead of a local general fallback', () => {
  assert.match(source, /resolveRemoteAgentId/);
  assert.doesNotMatch(source, /selectedAgentId \|\| 'general'/);
});
