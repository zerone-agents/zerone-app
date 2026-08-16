import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const navRailSource = readFileSync('src/components/layout/NavRail.tsx', 'utf8');

test('shows the signed-in identity without the account popover', () => {
  assert.doesNotMatch(navRailSource, /UserPopover/);
  assert.match(navRailSource, /useUserInfo/);
});

test('keeps the signed-in identity styled as a button without a click handler', () => {
  const footerSource = navRailSource.slice(
    navRailSource.indexOf('<div className="flex flex-col gap-1 px-2 py-2">'),
  );
  const identityButton = footerSource.match(/<Button[\s\S]*?<\/Button>/)?.[0];

  assert.ok(identityButton);
  assert.match(identityButton, /variant="ghost"/);
  assert.doesNotMatch(identityButton, /onClick=/);
});

test('shows a loading state until the user lookup finishes', () => {
  assert.match(navRailSource, /userInfo, loading: userInfoLoading/);
  assert.match(navRailSource, /aria-busy=\{userInfoLoading\}/);
  assert.match(navRailSource, /userInfoLoading \? t\("common\.loading"\)/);
  assert.match(navRailSource, /userInfoLoading \? \(\s*<SpinnerGap size=\{20\} className="animate-spin" \/>/);
});

test('shows the user name initial without loading an avatar image', () => {
  const userInfoSource = readFileSync('src/hooks/useUserInfo.ts', 'utf8');

  assert.match(navRailSource, /userInfo\?\.display_name\?\.trim\(\) \|\| userInfo\?\.username\?\.trim\(\)/);
  assert.match(navRailSource, /Array\.from\(userName\)\[0\]\?\.toLocaleUpperCase\(\)/);
  assert.match(navRailSource, /\{userInitial\}/);
  assert.doesNotMatch(navRailSource, /<img|userInfo\?\.avatar/);
  assert.doesNotMatch(userInfoSource, /fetchAvatar|resolveAvatar/);
});
