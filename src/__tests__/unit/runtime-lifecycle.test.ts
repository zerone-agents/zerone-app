import assert from 'node:assert/strict';
import test from 'node:test';
import { trackRuntimeCreation, closeSessionRuntimes } from '../../lib/session-store/lifecycle';

test('shutdown waits for initializing and background runtimes and rejects new work', async () => {
  let finishInit!: () => void;
  const init = new Promise<void>(resolve => { finishInit = resolve; });
  let closed = 0;
  const pending = trackRuntimeCreation(async () => {
    await init;
    return { close: async () => { closed++; } };
  });
  const background = await trackRuntimeCreation(async () => ({ close: async () => { closed++; } }));
  let done = false;
  const stopping = closeSessionRuntimes().then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  assert.equal(closed, 1);
  await assert.rejects(trackRuntimeCreation(async () => ({ close: async () => {} })), /shutting down/);
  finishInit();
  const initialized = await pending;
  await stopping;
  await Promise.all([initialized.close(), background.close()]);
  assert.equal(closed, 2);
});
