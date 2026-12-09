import assert from 'node:assert/strict';
import test from 'node:test';
import type { Agent } from '@zerone-agent/agent-sdk';
import { registerConversation, unregisterConversation, closeAllConversations, getConversation } from '../../lib/conversation-registry';

test('unregister awaits the owning runtime and retains the Agent until writes settle', async () => {
  let settle!: () => void;
  const pending = new Promise<void>(resolve => { settle = resolve; });
  let runtimeCloses = 0;
  const agent = { close: async () => { throw new Error('must close through runtime'); } } as unknown as Agent;
  registerConversation('closing', agent, async () => { runtimeCloses++; await pending; });
  let finished = false;
  const closing = Promise.resolve(unregisterConversation('closing')).then(() => { finished = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false);
    assert.equal(getConversation('closing'), agent);
    const second = unregisterConversation('closing');
    settle();
    await Promise.all([closing, second]);
    assert.equal(runtimeCloses, 1);
    assert.equal(getConversation('closing'), undefined);
  } finally { settle(); await closing; }
});

test('shutdown waits for every runtime and propagates settlement failure', async () => {
  const agent = { close: async () => {} } as unknown as Agent;
  let otherClosed = false;
  registerConversation('bad', agent, async () => { throw new Error('checkpoint failed'); });
  registerConversation('good', agent, async () => { otherClosed = true; });
  await assert.rejects(closeAllConversations(), /checkpoint failed|settlement/i);
  assert.equal(otherClosed, true);
});

test('a stopped runtime is unregistered even when its final checkpoint failed', async () => {
  const failure = new Error('fencing: lease expired or identity mismatch');
  const agent = { close: async () => {} } as unknown as Agent;
  registerConversation('failed-settled', agent, async () => { throw failure; }, () => true);

  await assert.rejects(unregisterConversation('failed-settled'), error => error === failure);
  assert.equal(getConversation('failed-settled'), undefined);
  registerConversation('failed-settled', agent);
  await unregisterConversation('failed-settled');
});

test('an unproven close failure still blocks replacement until writers stop', async () => {
  const failure = new Error('close timed out without a completion handle');
  const agent = { close: async () => {} } as unknown as Agent;
  let stopped = false;
  registerConversation('failed-pending', agent, async () => { throw failure; }, () => stopped);

  await assert.rejects(unregisterConversation('failed-pending'), error => error === failure);
  assert.equal(getConversation('failed-pending'), agent);
  assert.throws(() => registerConversation('failed-pending', agent), /already registered/);
  stopped = true;
  await assert.rejects(unregisterConversation('failed-pending'), error => error === failure);
  assert.equal(getConversation('failed-pending'), undefined);
});
