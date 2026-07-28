import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const files = [
  'src/app/api/chat/_request-validator.ts',
  'src/app/api/chat/route.ts',
  'src/lib/agent-client/resolve-config.ts',
  'src/lib/agent-client.ts',
];

const removedDebugMarkers = [
  '[chat API]',
  '[agent-client] Resolved provider:',
  '[agent-client] remoteCfg status:',
  '[agent-client] Final prompt',
  '[agent-client] Final agent options:',
  '[mcp-load]',
];

test('chat request paths do not emit routine debug logs or prompt content', () => {
  const source = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  for (const marker of removedDebugMarkers) {
    assert.doesNotMatch(source, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
