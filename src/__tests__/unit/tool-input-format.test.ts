import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildToolInputMarkdown } from '../../lib/tool-input-format';

test('renders a malformed tool input string without object-field access', () => {
  const input = '{"command": "pkill -f \\"vite --host';

  assert.doesNotThrow(() => buildToolInputMarkdown(input));
  assert.equal(
    buildToolInputMarkdown(input),
    `\`\`\`text\n${input}\n\`\`\``,
  );
});

test('renders Edit replacements as separate code blocks instead of table cells', () => {
  const input = {
    file_path: '/workspace/src/utils/retry.ts',
    old_string: 'const retries = 3;',
    new_string: 'const retries = 5;',
  };

  assert.equal(
    buildToolInputMarkdown(input),
    [
      '| Key | Value |',
      '| --- | ----- |',
      '| file_path | /workspace/src/utils/retry.ts |',
      '',
      '**old_string**',
      '```ts',
      'const retries = 3;',
      '```',
      '',
      '**new_string**',
      '```ts',
      'const retries = 5;',
      '```',
    ].join('\n'),
  );
});
