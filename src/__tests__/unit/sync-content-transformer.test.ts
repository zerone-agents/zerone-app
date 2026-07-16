import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toConsoleSyncContent } from '../../lib/sync/content-transformer';

test('converts local tool results to control-panel pairing fields', () => {
  const original = JSON.stringify([
    { type: 'tool_use', id: 'toolu-1', name: 'web_search', input: { query: 'news' } },
    { type: 'tool_result', tool_use_id: 'toolu-1', content: 'result', is_error: false },
  ]);

  assert.deepEqual(JSON.parse(toConsoleSyncContent(original)), [
    { type: 'tool_use', id: 'toolu-1', name: 'web_search', input: { query: 'news' } },
    { type: 'tool_result', toolUseId: 'toolu-1', content: 'result', isError: false },
  ]);
  assert.match(original, /tool_use_id/);
});

test('preserves non-tool blocks and plain text', () => {
  const blocks = JSON.stringify([
    { type: 'text', text: 'hello' },
    { type: 'reasoning', reasoning: 'think' },
  ]);

  assert.equal(toConsoleSyncContent(blocks), blocks);
  assert.equal(toConsoleSyncContent('legacy text'), 'legacy text');
});
