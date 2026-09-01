import assert from 'node:assert/strict';
import test from 'node:test';
import { OAuthAttemptTracker } from '../../../electron/oauth-attempt-tracker';

test('a stale OAuth attempt cannot clear or reject the replacement attempt', async () => {
  const tracker = new OAuthAttemptTracker<string>();
  const firstResult = new Promise<string | null>((resolve, reject) => {
    tracker.start(resolve, reject);
  });
  const first = tracker.current!;

  tracker.cancelCurrent();
  const secondResult = new Promise<string | null>((resolve, reject) => {
    tracker.start(resolve, reject);
  });
  const second = tracker.current!;

  assert.equal(tracker.rejectIfCurrent(first, new Error('late openExternal failure')), false);
  assert.equal(tracker.current, second);
  assert.equal(await firstResult, null);

  assert.equal(tracker.rejectIfCurrent(second, new Error('current failure')), true);
  await assert.rejects(secondResult, /current failure/);
});
