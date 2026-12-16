import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkspaceRouter, type NextRouterLike } from '../../lib/workspace-navigation/router-facade';

const CURRENT = 'http://localhost/chat/one';

function createNextRouter(calls: Array<{ operation: string; href: string; options?: unknown }>): NextRouterLike {
  return {
    push(href, options) { calls.push({ operation: 'push', href, options }); },
    replace(href, options) { calls.push({ operation: 'replace', href, options }); },
    back() { calls.push({ operation: 'back', href: '' }); },
    forward() { calls.push({ operation: 'forward', href: '' }); },
    refresh() { calls.push({ operation: 'refresh', href: '' }); },
    prefetch() {},
  };
}

test('facade rejects before Next router commit and does not throw', () => {
  const calls: Array<{ operation: string; href: string; options?: unknown }> = [];
  let confirmCalls = 0;
  const router = createWorkspaceRouter({
    nextRouter: createNextRouter(calls),
    confirmNavigation: () => { confirmCalls += 1; return false; },
    currentUrl: () => CURRENT,
  });

  assert.equal(router.push('/settings'), false);
  assert.equal(confirmCalls, 1);
  assert.deepEqual(calls, []);
});

test('facade confirms once for accepted push and replace', () => {
  const calls: Array<{ operation: string; href: string; options?: unknown }> = [];
  let confirmCalls = 0;
  const router = createWorkspaceRouter({
    nextRouter: createNextRouter(calls),
    confirmNavigation: () => { confirmCalls += 1; return true; },
    currentUrl: () => CURRENT,
  });

  assert.equal(router.push('/settings', { scroll: false }), true);
  assert.equal(router.replace('/chat/two'), true);
  assert.equal(confirmCalls, 2);
  assert.deepEqual(calls, [
    { operation: 'push', href: '/settings', options: { scroll: false } },
    { operation: 'replace', href: '/chat/two', options: {} },
  ]);
});

test('caller confirmation survives await and is consumed by the matching facade action', async () => {
  const calls: Array<{ operation: string; href: string; options?: unknown }> = [];
  let confirmCalls = 0;
  let allowed = true;
  const router = createWorkspaceRouter({
    nextRouter: createNextRouter(calls),
    confirmNavigation: () => { confirmCalls += 1; return allowed; },
    currentUrl: () => CURRENT,
  });

  const approval = router.confirm({ operation: 'push', url: '/settings/?b=2&a=1' });
  assert.ok(approval);
  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  allowed = false;

  assert.equal(router.push('/settings?a=1&b=2#providers', { approval }), true);
  assert.equal(confirmCalls, 1);
  assert.deepEqual(calls, [{ operation: 'push', href: '/settings?a=1&b=2#providers', options: {} }]);
});

test('mismatched approval falls back to confirmation instead of bypassing it', () => {
  const calls: Array<{ operation: string; href: string; options?: unknown }> = [];
  let confirmCalls = 0;
  let allowed = true;
  const router = createWorkspaceRouter({
    nextRouter: createNextRouter(calls),
    confirmNavigation: () => { confirmCalls += 1; return allowed; },
    currentUrl: () => CURRENT,
  });
  const approval = router.confirm({ operation: 'push', url: '/settings' });
  assert.ok(approval);
  confirmCalls = 0;
  allowed = false;

  assert.equal(router.push('/chat/two', { approval }), false);
  assert.equal(confirmCalls, 1);
  assert.deepEqual(calls, []);
});

test('approval from a previous source route cannot bypass the new route guard', () => {
  const calls: Array<{ operation: string; href: string; options?: unknown }> = [];
  let currentUrl = CURRENT;
  let confirmCalls = 0;
  let allowed = true;
  const router = createWorkspaceRouter({
    nextRouter: createNextRouter(calls),
    confirmNavigation: () => { confirmCalls += 1; return allowed; },
    currentUrl: () => currentUrl,
  });
  const approval = router.confirm({ operation: 'push', url: '/chat/forked' });
  assert.ok(approval);
  confirmCalls = 0;
  currentUrl = 'http://localhost/chat/two';
  allowed = false;

  assert.equal(router.push('/chat/forked', { approval }), false);
  assert.equal(confirmCalls, 1, 'the stale approval falls back to the new route confirmation');
  assert.deepEqual(calls, []);
});

test('inactive caller approval cannot bypass the current route guard', () => {
  const calls: Array<{ operation: string; href: string; options?: unknown }> = [];
  let active = true;
  let confirmCalls = 0;
  let allowed = true;
  const router = createWorkspaceRouter({
    nextRouter: createNextRouter(calls),
    confirmNavigation: () => { confirmCalls += 1; return allowed; },
    currentUrl: () => CURRENT,
  });
  const approval = router.confirm({
    operation: 'push',
    url: '/chat/forked',
    isActive: () => active,
  });
  assert.ok(approval);
  confirmCalls = 0;
  active = false;
  allowed = false;

  assert.equal(router.push('/chat/forked', { approval }), false);
  assert.equal(confirmCalls, 1, 'the inactive approval falls back to confirmation');
  assert.deepEqual(calls, []);
});

test('facade does not read the Next debug global', () => {
  const calls: Array<{ operation: string; href: string; options?: unknown }> = [];
  const router = createWorkspaceRouter({
    nextRouter: createNextRouter(calls),
    confirmNavigation: () => true,
    currentUrl: () => CURRENT,
  });

  assert.equal(router.push('/settings'), true);
  assert.equal(calls.length, 1);
});
