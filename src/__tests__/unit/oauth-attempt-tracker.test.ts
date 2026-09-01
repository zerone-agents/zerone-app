import assert from 'node:assert/strict';
import test from 'node:test';
import { OAuthAttemptTracker } from '../../../electron/oauth-attempt-tracker';

test('overlapping OAuth callers share one attempt so its callback cannot complete a replacement', async () => {
  const tracker = new OAuthAttemptTracker<string>();
  const first = tracker.start();
  const second = tracker.start();

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.attempt, first.attempt);
  const callbackAttempt = tracker.takeCurrent();
  assert.equal(callbackAttempt, first.attempt);
  callbackAttempt!.resolve('tokens-from-a');
  assert.equal(await first.attempt.promise, 'tokens-from-a');
  assert.equal(await second.attempt.promise, 'tokens-from-a');
});

test('a cancelled attempt cannot reject a later attempt', async () => {
  const tracker = new OAuthAttemptTracker<string>();
  const first = tracker.start().attempt;
  tracker.cancelCurrent();
  const second = tracker.start().attempt;

  assert.equal(await first.promise, null);
  assert.equal(tracker.rejectIfCurrent(first, new Error('late openExternal failure')), false);
  assert.equal(tracker.current, second);

  assert.equal(tracker.rejectIfCurrent(second, new Error('current failure')), true);
  await assert.rejects(second.promise, /current failure/);
});
