import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const navRailSource = readFileSync('src/components/layout/NavRail.tsx', 'utf8');

test('shows the signed-in identity without the account popover', () => {
  assert.doesNotMatch(navRailSource, /UserPopover/);
  assert.match(navRailSource, /useUserInfo/);
});
