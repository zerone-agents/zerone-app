import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { getStreamRegistry } from '../../lib/stream-registry';
import type { AgentRuntimeEvent } from '../../types';
import { isStreamSignal } from '../../lib/live-stream/control-validation';
import { ControlDelivery } from '../../lib/live-stream/control-delivery';
import { encodedFrameBytes, MAX_DATA_FRAME_BYTES } from '../../lib/live-stream/protocol';
import { formatStreamSignalError, getStreamSignalError } from '../../lib/live-stream/signal-error';
import { translate } from '../../i18n';

afterEach(() => getStreamRegistry().dispose());

async function failedSignal(event: AgentRuntimeEvent) {
  const registry = getStreamRegistry();
  const sessionId = crypto.randomUUID();
  const { generation } = registry.register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) { controller.enqueue(event); controller.close(); },
  }), { sdkSessionId: '' });
  await generation.terminalObserved;
  const signal = registry.getSignals(sessionId, generation.generationId)[0];
  assert.ok(signal);
  return { signal, snapshot: registry.getSnapshot(sessionId, generation.generationId)! };
}

it('sends a locale-neutral failure code rather than a serialized JSON preview', async () => {
  const { signal } = await failedSignal({ type: 'result', data: JSON.stringify({ subtype: 'success', truncated: true }) });
  assert.doesNotMatch(signal.preview ?? '', /"errorCode"/);
  assert.deepEqual(signal.failure, { errorCode: 'chat.error.responseInterrupted' });
  assert.equal(signal.preview, undefined);
});

it('projects a long persistence failure without truncating JSON or changing the full snapshot', async () => {
  const payload = JSON.stringify({ category: 'persistence',
    rawMessage: 'WriteNotAuthorizedError: fencing: lease expired ' + 'diagnostic detail '.repeat(10000),
    details: 'Pending writes retained '.repeat(10000) });
  const { signal, snapshot } = await failedSignal({ type: 'error', data: payload });
  assert.doesNotMatch(signal.preview ?? '', /"category"|"rawMessage"/);
  assert.deepEqual(signal.failure, { errorCode: 'chat.error.persistenceFailed' });
  assert.equal(signal.preview, undefined);
  assert.equal(snapshot.error, payload);
  assert.ok(JSON.stringify(signal).length < 2048);
  assert.ok(isStreamSignal(JSON.parse(JSON.stringify(signal))));
});

it('bounds pathological parameters so a validated failure still fits the actual control channel', async () => {
  const errorParams = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['param' + i, '\u0000'.repeat(1000)]));
  const { signal } = await failedSignal({ type: 'error', data: JSON.stringify({ errorCode: 'streamError.general', errorParams }) });
  assert.equal(Object.keys(signal.failure!.errorParams!).length, 8);
  assert.ok(Object.values(signal.failure!.errorParams!).every(value => typeof value === 'string' && value.length === 512));
  assert.ok(encodedFrameBytes(signal) < MAX_DATA_FRAME_BYTES);
  assert.ok(isStreamSignal(signal));
  const sent: string[] = [];
  let failures = 0;
  const delivery = new ControlDelivery({ readyState: 1, bufferedAmount: 0,
    send: (data, done) => { sent.push(data); done(); } }, () => { failures++; });
  try {
    delivery.send(signal);
    assert.equal(failures, 0);
    assert.equal(sent.length, 1);
    assert.ok(isStreamSignal(JSON.parse(sent[0])));
    assert.equal(delivery.acknowledge({ type: 'stream.signal-ack', sessionId: signal.sessionId,
      generationId: signal.generationId, eventId: signal.eventId }), true);
  } finally { delivery.dispose(); }
});

it('validates failure field types, limits and signal kind before accepting control data', async () => {
  const { signal } = await failedSignal({ type: 'error', data: 'Plain failure' });
  for (const failure of [null, [], {}, { errorCode: 123 }, { errorCode: 'x'.repeat(129) },
    { message: 'x'.repeat(513) }, { message: '' }, { errorCode: 'streamError.general', errorParams: [] },
    { errorCode: 'streamError.general', errorParams: { message: 'x'.repeat(513) } },
    { errorCode: 'streamError.general', errorParams: { message: {} } },
    { errorCode: 'streamError.general', errorParams: { message: NaN } },
    { errorCode: 'streamError.general', errorParams: { 'unsafe[': 'text' } },
    { errorCode: 'streamError.general', errorParams: Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['p' + i, i])) },
  ]) assert.equal(isStreamSignal({ ...signal, failure }), false);
  assert.equal(isStreamSignal({ ...signal, kind: 'completed' }), false);
  assert.equal(isStreamSignal(signal), true);
});

it('translates before trimming the readable preview and retains ordinary plaintext errors', () => {
  const message = 'x'.repeat(1000);
  const error = getStreamSignalError({ error: JSON.stringify({ errorCode: 'streamError.general', errorParams: { message } }),
    errorCode: null, errorParams: null });
  for (const locale of ['zh', 'en'] as const) {
    const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate(locale, key, params);
    assert.equal(formatStreamSignalError(error, t, t('notification.failed')), t('streamError.general', { message }).slice(0, 512));
    assert.equal(formatStreamSignalError(getStreamSignalError({ error: 'Socket disconnected', errorCode: null, errorParams: null }), t, ''), 'Socket disconnected');
    // A mixed-version peer's complete JSON can be decoded; already truncated
    // JSON must fall back to a readable generic label, not leak its fragments.
    assert.equal(formatStreamSignalError(getStreamSignalError({ error: '{"errorCode":"chat.error.responseInterrupted"}', errorCode: null, errorParams: null }), t, ''), t('chat.error.responseInterrupted'));
    assert.equal(formatStreamSignalError(getStreamSignalError({ error: '{"errorCode":"chat.error.persistenceFailed","rawMessage":"truncated', errorCode: null, errorParams: null }), t, t('notification.failed')), t('notification.failed'));
  }
});

it('falls back safely for unknown or prototype translation codes instead of aborting notification delivery', () => {
  const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate('zh', key, params);
  for (const errorCode of ['constructor', 'toString', '__proto__', 'chat.error.futureCode']) {
    assert.equal(formatStreamSignalError({ errorCode }, t, 'Failure fallback'), 'Failure fallback');
    assert.equal(formatStreamSignalError({ errorCode, message: 'Readable error' }, t, 'Failure fallback'), 'Readable error');
    const projected = getStreamSignalError({ error: JSON.stringify({ errorCode, userMessage: 'Readable error' }), errorCode: null, errorParams: null });
    assert.equal(formatStreamSignalError(projected, t, 'Failure fallback'), 'Readable error');
  }
});
