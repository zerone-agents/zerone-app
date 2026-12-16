import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNavigationApprovalRegistry } from '../../lib/workspace-navigation/approval';

const CURRENT = 'http://localhost/chat/one';

test('approval is destination and operation scoped and one-shot', () => {
  const registry = createNavigationApprovalRegistry();
  const approval = registry.issue({ operation: 'push', url: '/settings' }, CURRENT);

  assert.equal(registry.consume(approval, '/chat/two', 'push', CURRENT), false);
  assert.equal(registry.consume(approval, '/settings', 'replace', CURRENT), false);
  assert.equal(approval.consumed, false);
  assert.equal(registry.consume(approval, '/settings', 'push', CURRENT), true);
  assert.equal(approval.consumed, true);
  assert.equal(registry.consume(approval, '/settings', 'push', CURRENT), false);
});

test('approval survives async work and accepts canonical URL variants', async () => {
  const registry = createNavigationApprovalRegistry();
  const approval = registry.issue({ operation: 'push', url: '/settings/?b=2&a=1' }, CURRENT);

  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(registry.consume(approval, '/settings?a=1&b=2#providers', 'push', CURRENT), true);
});

test('path-prefix approval only accepts matching same-origin descendants', () => {
  const registry = createNavigationApprovalRegistry();
  const approval = registry.issue({ operation: 'push', pathPrefix: '/chat/' }, CURRENT);

  assert.equal(registry.consume(approval, '/chat/session-a', 'push', CURRENT), true);
  const other = registry.issue({ operation: 'push', pathPrefix: '/chat/' }, CURRENT);
  assert.equal(registry.consume(other, 'https://example.com/chat/session-a', 'push', CURRENT), false);
  assert.equal(registry.consume(other, '/settings', 'push', CURRENT), false);
});

test('root path-prefix approval accepts same-origin paths without generating a double slash', () => {
  const registry = createNavigationApprovalRegistry();
  const approval = registry.issue({ operation: 'push', pathPrefix: '/' }, CURRENT);

  assert.equal(registry.consume(approval, '/settings', 'push', CURRENT), true);
  const other = registry.issue({ operation: 'push', pathPrefix: '/' }, CURRENT);
  assert.equal(registry.consume(other, 'https://example.com/settings', 'push', CURRENT), false);
});

test('approvals belong to their registry instance', () => {
  const first = createNavigationApprovalRegistry();
  const second = createNavigationApprovalRegistry();
  const approval = first.issue({ operation: 'push', url: '/settings' }, CURRENT);

  assert.equal(second.consume(approval, '/settings', 'push', CURRENT), false);
  assert.equal(first.consume(approval, '/settings', 'push', CURRENT), true);
});

test('approval cannot be consumed after the source route changes', () => {
  const registry = createNavigationApprovalRegistry();
  const approval = registry.issue({ operation: 'push', url: '/chat/forked' }, CURRENT);

  assert.equal(registry.consume(approval, '/chat/forked', 'push', 'http://localhost/chat/two'), false);
  assert.equal(approval.consumed, true, 'a stale approval is permanently invalidated');
});

test('approval cannot be consumed after its caller becomes inactive', () => {
  const registry = createNavigationApprovalRegistry();
  let active = true;
  const approval = registry.issue({
    operation: 'push',
    url: '/chat/forked',
    isActive: () => active,
  }, CURRENT);

  active = false;
  assert.equal(registry.consume(approval, '/chat/forked', 'push', CURRENT), false);
  assert.equal(approval.consumed, true, 'an inactive caller permanently invalidates the approval');
});
