import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const files = [
  'src/hooks/useStreamSubscription.ts',
  'src/lib/ws-server.ts',
  'src/lib/queue-drainer.ts',
  'src/lib/stream-registry.ts',
  'src/lib/stream-session-manager.ts',
  'src/lib/runtime-websocket-client.ts',
];

test('stream trace keeps warnings but omits routine logs', () => {
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /console\.log\(\s*['"]\[stream-trace\]/);
  }

  const clientSource = readFileSync('src/lib/runtime-websocket-client.ts', 'utf8');
  assert.match(clientSource, /console\.warn\(\s*['"]\[stream-trace\] ws close/);
});
