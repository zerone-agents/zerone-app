import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DataSendScheduler } from '../../lib/live-stream/data-send-scheduler';

function fixture() {
  const sent: string[] = [];
  const callbacks: ((error?: Error) => void)[] = [];
  const socket = { bufferedAmount: 0, readyState: 1,
    send(data: string, callback: (error?: Error) => void) { sent.push(data); callbacks.push(callback); },
  };
  const scheduler = new DataSendScheduler(socket);
  scheduler.replaceEpoch('a', 'e'); scheduler.replaceEpoch('b', 'e');
  return { sent, callbacks, socket, scheduler };
}

it('data scheduler prioritizes foreground at every send boundary and serializes sends', () => {
  const { scheduler, sent, callbacks } = fixture();
  scheduler.enqueue('a', 'e', 'background', { name: 'background' });
  scheduler.enqueue('b', 'e', 'foreground-replay', { name: 'foreground' });
  scheduler.pump();
  assert.equal(JSON.parse(sent[0]).name, 'foreground');
  scheduler.pump();
  assert.equal(sent.length, 1);
  callbacks.shift()!();
  assert.equal(JSON.parse(sent[1]).name, 'background');
});

it('data scheduler checks shared buffering and drops replaced epoch work', () => {
  const { scheduler, socket, sent } = fixture();
  scheduler.enqueue('a', 'e', 'background', { name: 'old' });
  scheduler.replaceEpoch('a', 'new');
  scheduler.enqueue('b', 'e', 'foreground-live', { name: 'valid' });
  socket.bufferedAmount = 1024 * 1024;
  scheduler.pump();
  assert.equal(sent.length, 0);
  socket.bufferedAmount = 0;
  scheduler.pump();
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]).name, 'valid');
});

it('data scheduler enforces frames and bounded queues without leaking accounting', () => {
  const { scheduler } = fixture();
  assert.equal(scheduler.enqueue('a', 'e', 'background', { data: 'x'.repeat(65536) }), false);
  let accepted = 0;
  while (scheduler.enqueue('a', 'e', 'background', { data: 'x'.repeat(32768) })) accepted++;
  assert.ok(accepted > 0 && accepted < 100);
  scheduler.replaceEpoch('a', 'new');
  assert.equal(scheduler.queuedBytes, 0);
});

it('data scheduler suppresses stale completion callbacks and services both background sessions', () => {
  const { scheduler, sent, callbacks } = fixture();
  let staleCallback = false;
  scheduler.enqueue('a', 'e', 'foreground-replay', { name: 'old' }, () => { staleCallback = true; });
  scheduler.pump();
  scheduler.replaceEpoch('a', 'new');
  for (let i = 0; i < 8; i++) {
    scheduler.enqueue('a', 'new', 'background', { name: 'a', data: 'x'.repeat(8192) });
    scheduler.enqueue('b', 'e', 'background', { name: 'b', data: 'x'.repeat(32768) });
  }
  while (callbacks.length) callbacks.shift()!();
  assert.equal(staleCallback, false);
  const names = sent.slice(1).map(frame => JSON.parse(frame).name);
  assert.equal(names.filter(name => name === 'a').length, 8);
  assert.equal(names.filter(name => name === 'b').length, 8);
  assert.ok(names.indexOf('b') < 8);
  assert.equal(scheduler.queuedBytes, 0);
});
