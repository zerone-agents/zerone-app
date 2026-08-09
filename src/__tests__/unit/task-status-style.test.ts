import assert from 'node:assert/strict';
import test from 'node:test';

import { getTaskTitleStatusClass } from '../../lib/task-status-style';

test('only cancelled task titles use a strikethrough', () => {
  assert.doesNotMatch(getTaskTitleStatusClass('completed') ?? '', /line-through/);
  assert.match(getTaskTitleStatusClass('cancelled') ?? '', /line-through/);
});
