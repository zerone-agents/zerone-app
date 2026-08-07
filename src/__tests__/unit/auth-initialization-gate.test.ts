import assert from 'node:assert/strict';
import test from 'node:test';
import { getUserInfoAfterAuthInitialization } from '../../../electron/auth-startup';

test('does not expose an empty user cache before authentication initialization finishes', async () => {
  let finishInitialization!: () => void;
  const initialization = new Promise<void>((resolve) => {
    finishInitialization = resolve;
  });
  let userInfoRead = false;

  const pendingUser = getUserInfoAfterAuthInitialization(initialization, () => {
    userInfoRead = true;
    return { id: 'signed-in-user' };
  });

  await Promise.resolve();
  assert.equal(userInfoRead, false);

  finishInitialization();

  assert.deepEqual(await pendingUser, { id: 'signed-in-user' });
  assert.equal(userInfoRead, true);
});
