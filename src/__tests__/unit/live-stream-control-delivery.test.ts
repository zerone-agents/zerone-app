import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ControlDelivery, CONTROL_BUFFER_LIMIT } from '../../lib/live-stream/control-delivery';
import type { StreamSignal } from '../../lib/live-stream/protocol';

function signal(): StreamSignal {
  return { type: 'stream.signal', sessionId: 's', generationId: 'g', eventId: 'g:1', eventSeq: 1,
    kind: 'permission', action: 'requested', emittedAt: Date.now(), deliveryDeadlineAt: Date.now() + 250,
    summary: { phase: 'active', pendingPermission: true, pendingQuestions: 0 } };
}
function fixture() {
  let failures = 0;
  const sent: string[] = [];
  const socket = { readyState: 1, bufferedAmount: 0, send(data: string, callback: (error?: Error) => void) {
    sent.push(data); callback();
  } };
  const delivery = new ControlDelivery(socket, () => { failures++; });
  return { socket, delivery, sent, failures: () => failures };
}
const ack = { type: 'stream.signal-ack', sessionId: 's', generationId: 'g', eventId: 'g:1' };

describe('live stream control delivery', () => {
  it('requires renderer ACK, not a successful socket callback; failure closes once', t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    const f = fixture();
    f.delivery.send(signal());
    t.mock.timers.tick(249);
    assert.equal(f.failures(), 0);
    assert.equal(f.delivery.acknowledge({ ...ack, generationId: 'old' }), false);
    t.mock.timers.tick(1);
    assert.equal(f.failures(), 1);
    f.delivery.send(signal());
    t.mock.timers.tick(1000);
    assert.equal(f.sent.length, 1);
    assert.equal(f.failures(), 1);
  });

  it('accepts only matching timely ACK and disposes all deadline timers', t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    const f = fixture();
    f.delivery.send(signal());
    assert.equal(f.delivery.acknowledge(ack), true);
    t.mock.timers.tick(300);
    assert.equal(f.failures(), 0);
    f.delivery.send(signal());
    f.delivery.dispose();
    t.mock.timers.tick(300);
    assert.equal(f.failures(), 0);
  });

  it('does not extend deadlines on repeated subscribe or accept late ACK after event-loop suspension', t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    const f = fixture();
    f.delivery.send(signal());
    t.mock.timers.tick(200);
    f.delivery.send(signal());
    t.mock.timers.setTime(1251);
    assert.equal(f.delivery.acknowledge(ack), false);
    assert.equal(f.failures(), 1);
  });

  it('rejects saturated, closed or oversized control sends and catches transport exceptions', () => {
    for (const setup of [
      (f: ReturnType<typeof fixture>) => { f.socket.bufferedAmount = CONTROL_BUFFER_LIMIT + 1; },
      (f: ReturnType<typeof fixture>) => { f.socket.readyState = 3; },
      (f: ReturnType<typeof fixture>) => { f.socket.send = () => { throw new Error('closed'); }; },
    ]) {
      const f = fixture(); setup(f); f.delivery.send(signal());
      assert.equal(f.failures(), 1);
    }
    const f = fixture();
    f.delivery.send({ type: 'stream.generation-inventory', payload: 'x'.repeat(65536) });
    assert.equal(f.failures(), 1);
    assert.equal(f.sent.length, 0);
  });
});
