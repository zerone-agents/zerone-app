import assert from 'node:assert/strict';
import { test } from 'node:test';

import { navigateToNewChat } from '../../lib/new-chat-navigation';

test('navigates to New Chat without forcing a second route refresh', () => {
  const calls: string[] = [];

  navigateToNewChat({
    push: (href) => { calls.push(`push:${href}`); return true; },
    refresh: () => calls.push('refresh'),
  });

  assert.deepEqual(calls, ['push:/chat']);
});
