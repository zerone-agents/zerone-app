import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildToolInputMarkdown, buildToolInputMarkdownForTool } from '../../lib/tool-input-format';

test('includes description when requested for a MultiTask subtask parameter list', () => {
  assert.match(
    buildToolInputMarkdown({ description: 'Implement storage', maxTurns: 40 }, { includeDescription: true }),
    /description/,
  );
});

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

test('renders Memory replacement text using content mode', () => {
  const markdown = buildToolInputMarkdownForTool('Memory', {
    action: 'replace',
    record_id: 'memory-1',
    expected_revision: 3,
    new_text: 'Prefer focused diffs.\nKeep tests narrow.',
  });

  assert.doesNotMatch(markdown, /\| new_text \|/);
  assert.match(markdown, /\| action \| replace \|/);
  assert.match(markdown, /```text\nPrefer focused diffs\.\nKeep tests narrow\.\n```/);
});
