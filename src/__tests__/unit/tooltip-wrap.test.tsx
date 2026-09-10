import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReactElement } from 'react';

import { TooltipContent } from '../../components/ui/tooltip';

test('tooltips use normal wrapping by default', () => {
  const portal = TooltipContent({ children: 'A long tooltip title' });
  const content = portal.props.children as ReactElement<{ className: string }>;

  assert.match(content.props.className, /(?:^|\s)text-wrap(?:\s|$)/);
  assert.doesNotMatch(content.props.className, /(?:^|\s)text-balance(?:\s|$)/);
});
