import assert from 'node:assert/strict';
import test from 'node:test';
import type { MessageRecord } from '@zerone-agent/agent-sdk/store';
import { orderHistoryForDisplay } from '../../lib/session-store/history';

function record(id: string, createdAt: string, timestamp?: string): MessageRecord {
  return { recordId: id, messageId: id, kind: 'message', actor: { kind: 'main' }, createdAt,
    message: { id, role: 'user', content: id, ...(timestamp === undefined ? {} : { timestamp }) } };
}

test('legacy messages with missing or invalid event times retain the stored time and stable ties', () => {
  const storedAt = '2026-12-03T00:00:05.000Z';
  const records = [record('legacy', storedAt), record('invalid', storedAt, 'not-a-date'),
    record('same-time', storedAt, storedAt), record('later', '2026-12-03T00:00:06.000Z')];
  const original = structuredClone(records);
  const displayed = orderHistoryForDisplay(records);
  assert.deepEqual(displayed.map(value => value.recordId), ['legacy', 'invalid', 'same-time', 'later']);
  assert.deepEqual(displayed.map(value => value.createdAt), records.map(value => value.createdAt));
  assert.deepEqual(records, original, 'Presentation cannot rewrite persisted records or invent missing event times');
  assert.equal(displayed[0].message.timestamp, undefined);
});

test('event times use comparable UTC display timestamps without mutating SDK messages', () => {
  const storedAt = '2026-12-03T00:00:10.000Z';
  const records = [record('later', storedAt, '2026-12-03T08:00:03+08:00'),
    record('earlier', storedAt, '2026-12-03T09:00:02+09:00')];
  const original = structuredClone(records);
  const displayed = orderHistoryForDisplay(records);
  assert.deepEqual(displayed.map(value => [value.recordId, value.createdAt]), [
    ['earlier', '2026-12-03T00:00:02.000Z'], ['later', '2026-12-03T00:00:03.000Z'],
  ]);
  assert.deepEqual(records, original);
});
