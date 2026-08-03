import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const subscriptionSource = readFileSync(
  new URL('../../lib/filesystem-subscriptions.ts', import.meta.url),
  'utf8',
);

test('filesystem subscriptions do not emit routine debug logs', () => {
  assert.doesNotMatch(subscriptionSource, /console\.(debug|info|log)/);
});

test('filesystem subscriptions keep the server dependency boundary lightweight', () => {
  assert.doesNotMatch(subscriptionSource, /from ['"]@\/lib\/files['"]/);
  assert.match(subscriptionSource, /from ['"]@\/lib\/filesystem-path['"]/);
});
