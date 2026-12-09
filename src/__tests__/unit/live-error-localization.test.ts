import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { translate, type Locale } from '../../i18n';
import { formatChatError, type ChatErrorTranslator } from '../../lib/chat-error-display';
import { getSdkResultErrorContent } from '../../lib/error-classifier';
import { StreamDocument } from '../../lib/live-stream/delta-reducer';
import { encodeDeltaBatches } from '../../lib/live-stream/event-codec';
import { getStreamRegistry } from '../../lib/stream-registry';
import type { AgentRuntimeEvent } from '../../types';

const truncated = { subtype: 'success', truncated: true, errors: ['socket disconnected'] };
const persistence = JSON.stringify({
  category: 'persistence',
  rawMessage: 'WriteNotAuthorizedError: fencing: lease expired or identity mismatch',
  details: 'Final checkpoint rejected',
});

afterEach(() => getStreamRegistry().dispose());

async function replay(events: AgentRuntimeEvent[]) {
  const registry = getStreamRegistry();
  const sessionId = crypto.randomUUID();
  const { generation } = registry.register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      for (const event of events) controller.enqueue(event);
      controller.close();
    },
  }), { sdkSessionId: '' });
  await generation.terminalObserved;
  const generationId = generation.generationId;
  const server = registry.getSnapshot(sessionId, generationId)!;
  const document = new StreamDocument({ sessionId, generationId }, server.startedAt);
  for (const batch of encodeDeltaBatches(registry.getReplay(sessionId, generationId, 0)!.events,
    { sessionId, generationId, subscriptionEpoch: 'test' })) {
    document.applyBatch(batch, 'test');
  }
  return { server, client: document.view() };
}

for (const locale of ['zh', 'en'] as Locale[]) {
  const t: ChatErrorTranslator = (key, params) => translate(locale, key, params);
  it(`keeps live and historical interrupted errors identical in ${locale}`, async () => {
    const payload = getSdkResultErrorContent(truncated);
    const { server, client } = await replay([
      { type: 'text', data: 'Partial answer' },
      { type: 'result', data: JSON.stringify(truncated) },
    ]);
    assert.equal(formatChatError(client.error!, t), formatChatError(payload, t));
    assert.equal(server.error, payload);
    assert.equal(client.error, payload);
    assert.equal(client.streamingContent, 'Partial answer', 'errors must not be baked into assistant text');
    assert.doesNotMatch(client.finalMessageContent ?? '', /\*\*Error:\*\*/);
  });

  it(`replaces interruption with full persistence diagnostics in ${locale}`, async () => {
    const { server, client } = await replay([
      { type: 'text', data: 'Partial answer' },
      { type: 'result', data: JSON.stringify(truncated) },
      { type: 'error', data: persistence },
    ]);
    assert.equal(formatChatError(client.error!, t), formatChatError(persistence, t));
    assert.equal(client.error, persistence);
    assert.equal(server.error, persistence);
    assert.equal(client.errorCode, null);
    assert.equal(client.errorParams, null);
    assert.equal(client.streamingContent, 'Partial answer');
    assert.match(formatChatError(client.error!, t), /Final checkpoint rejected/);
    assert.match(formatChatError(client.error!, t), /lease expired/);
    assert.ok(formatChatError(client.error!, t).includes(t('chat.error.persistenceFailedHint')));
  });
}

it('preserves an error-only live snapshot without inventing assistant output', async () => {
  const { client } = await replay([{ type: 'error', data: persistence }]);
  assert.equal(client.error, persistence);
  assert.equal(client.phase, 'error');
  assert.equal(client.streamingContent, '');
  assert.deepEqual(client.streamingBlocks, []);
});
