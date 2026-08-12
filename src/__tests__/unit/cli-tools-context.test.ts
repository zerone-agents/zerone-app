import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { formatCliToolContextLine } from '../../lib/cli-tools-context';

describe('CLI tools system prompt context', () => {
  it('includes the executable command and version', () => {
    assert.equal(
      formatCliToolContextLine('GitHub CLI', 'gh', '2.78.0', 'Manage GitHub from the terminal'),
      '- GitHub CLI (command: gh, v2.78.0): Manage GitHub from the terminal',
    );
  });

  it('omits unavailable optional metadata', () => {
    assert.equal(formatCliToolContextLine('Custom tool', 'custom', null), '- Custom tool (command: custom)');
  });
});
