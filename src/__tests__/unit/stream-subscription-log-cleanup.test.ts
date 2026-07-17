import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const streamSubscriptionSource = readFileSync('src/hooks/useStreamSubscription.ts', 'utf8');
const sessionNotificationsSource = readFileSync('src/hooks/useSessionNotifications.ts', 'utf8');

test('stream subscriptions and session metadata fetches omit routine logs', () => {
  assert.doesNotMatch(streamSubscriptionSource, /console\.log\(\s*['"]\[useStreamSubscription\]/);
  assert.doesNotMatch(sessionNotificationsSource, /console\.log\(\s*['"]\[fetchSessionMeta\]/);
});
