import assert from 'node:assert/strict';
import test from 'node:test';
import { isRuntimeOwnerDead, runtimeOwner } from '../../lib/db/runtime-owner';

test('runtime owners carry the process identity without dropping the lease nonce', () => {
  assert.equal(runtimeOwner('nonce'), `process:${process.pid}:nonce`);
});

test('only a missing process proves an owner dead, including older chat and compact locks', t => {
  const calls: number[] = [];
  t.mock.method(process, 'kill', (pid: number, signal: number) => {
    assert.equal(signal, 0);
    calls.push(pid);
    if (pid === 100) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    if (pid === 200) throw Object.assign(new Error('denied'), { code: 'EPERM' });
    return true;
  });
  for (const owner of ['process:100:nonce', 'chat-100', 'compact-100']) assert.equal(isRuntimeOwnerDead(owner), true);
  for (const owner of ['process:200:nonce', 'process:300:nonce', 'old-uuid', 'process:0:nonce', 'process:-100:nonce', 'process:999999999999:nonce']) {
    assert.equal(isRuntimeOwnerDead(owner), false);
  }
  assert.deepEqual(calls, [100, 100, 100, 200, 300]);
});
