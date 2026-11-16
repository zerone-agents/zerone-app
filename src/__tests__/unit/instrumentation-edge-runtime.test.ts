import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync('src/instrumentation.ts', 'utf8');
const nodeSource = readFileSync('src/instrumentation-node.ts', 'utf8');

test('does not statically import Node-only diagnostic logging into Edge instrumentation', () => {
  assert.doesNotMatch(source, /^import .*diagnostic-log.*;$/m);
  assert.match(source, /if \(process\.env\.NEXT_RUNTIME === 'nodejs'\) \{[\s\S]*?import\('\.\/instrumentation-node'\)/);
  assert.doesNotMatch(source, /import\('\@\/lib\/diagnostic-log'\)/);
  assert.match(nodeSource, /import\('\@\/lib\/diagnostic-log'\)/);
});
