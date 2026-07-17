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
