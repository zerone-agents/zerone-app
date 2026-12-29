import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PromptInput, usePromptInputAttachments } from '../../components/ai-elements/prompt-input';
import { DraftRecovery } from '../../components/chat/DraftRecovery';
import { MessageQueue } from '../../components/chat/MessageQueue';
import { useMessageQueue } from '../../hooks/useMessageQueue';
import { useMessageQueueDrain } from '../../hooks/useMessageQueueDrain';
import { beginQueueEdit, clearQueue, enqueueMessage, getQueueEdit, peekMessage } from '../../lib/message-queue';
import { registerSendFn, tryDrainNow, unregisterSendFn } from '../../lib/queue-drainer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

for (const scenario of ['text', 'attachment', 'steer', 'discard']) {
  test('editing takes a message out of automatic dispatch: ' + scenario, async t => {
    const sessionId = 'queue-edit-' + scenario;
    const idle = Promise.withResolvers<Response>();
    const steerRequests: boolean[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/stream-status')) return idle.promise;
      assert.equal(url, '/api/chat/steer');
      const cancel = !!JSON.parse(String(init?.body)).cancel;
      steerRequests.push(cancel);
      if (cancel) {
        return Response.json({ pending: false }, { headers: { 'x-steer-item-state': 'withdrawn' } });
      }
      return Response.json({});
    });
    let queue!: ReturnType<typeof useMessageQueue>;
    let attachments!: ReturnType<typeof usePromptInputAttachments>;
    const restored: string[] = [];
    const restore = (text: string) => { restored.push(text); };
    const send = t.mock.fn(async () => true);
    function Files() {
      const value = usePromptInputAttachments();
      useEffect(() => { attachments = value; }, [value]);
      return null;
    }
    function Editor({ occupied }: { occupied: boolean }) {
      const state = useMessageQueue(sessionId);
      useMessageQueueDrain(sessionId, send);
      useEffect(() => { queue = state; }, [state]);
      return createElement(PromptInput, { onSubmit: () => {} },
        createElement(MessageQueue, { queue: state.queue, onEdit: state.editing ? undefined : state.editMessage,
          onSteer: state.steerQueuedMessage, onCancel: state.cancelMessage }),
        createElement(Files),
        createElement(DraftRecovery, { sessionId, draft: state.editing, hasInput: occupied, restore }));
    }
    let root!: ReactTestRenderer;
    try {
      await act(async () => { root = create(createElement(Editor, { occupied: scenario !== 'attachment' })); });
      await act(async () => {
        if (scenario === 'attachment') attachments.add([new File(['B'], 'B.txt')]);
        const id = queue.enqueue({ content: 'A', skillName: 'summary', skillSourceId: 'source',
          files: [{ id: 'a', name: 'A.txt', type: 'text/plain', data: 'QQ==', size: 1 }] });
        if (scenario === 'steer') queue.steerQueuedMessage(id);
      });
      await act(async () => root.root.findAllByType('button').find(b => b.props['aria-label'] === 'chat.queue.edit')!.props.onClick());
      assert.equal(peekMessage(sessionId), null);
      assert.equal(queue.editing?.content, 'A');
      assert.deepEqual(steerRequests, scenario === 'steer' ? [false, true] : []);
      await act(async () => idle.resolve(Response.json({ active: false })));
      assert.equal(send.mock.callCount(), 0);
      assert.deepEqual(restored, []);
      if (scenario === 'text') {
        await act(async () => root.unmount());
        await act(async () => { root = create(createElement(Editor, { occupied: true })); });
        assert.equal(queue.editing?.content, 'A');
      }
      if (scenario === 'discard') {
        await act(async () => root.root.findAllByType('button').find(b => b.props.children === 'messageInput.discardWaitingDraft')!.props.onClick());
      }
      await act(async () => {
        attachments.clear();
        root.update(createElement(Editor, { occupied: false }));
      });
      assert.deepEqual(restored, scenario === 'discard' ? [] : ['A']);
      assert.deepEqual(attachments.files.map(file => file.filename), scenario === 'discard' ? [] : ['A.txt']);
      assert.equal(getQueueEdit(sessionId), undefined);
      assert.equal(send.mock.callCount(), 0);
    } finally {
      await act(async () => root?.unmount());
      clearQueue(sessionId);
    }
  });
}

test('an edit cannot overwrite another draft or reclaim an already dispatched message', async t => {
  const sessionId = 'queue-edit-race';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ active: false }));
  const first = enqueueMessage(sessionId, { content: 'first' });
  const second = enqueueMessage(sessionId, { content: 'second' });
  const sending = Promise.withResolvers<boolean>();
  const dispatched = Promise.withResolvers<void>();
  registerSendFn(sessionId, () => { dispatched.resolve(); return sending.promise; });
  try {
    assert.ok(beginQueueEdit(sessionId, first));
    assert.equal(beginQueueEdit(sessionId, second), undefined);
    assert.equal(getQueueEdit(sessionId)?.content, 'first');
    getQueueEdit(sessionId)!.consume();
    tryDrainNow(sessionId);
    await dispatched.promise;
    assert.equal(beginQueueEdit(sessionId, second), undefined);
    sending.resolve(true);
    await sending.promise;
    assert.equal(getQueueEdit(sessionId), undefined);
    assert.equal(peekMessage(sessionId), null);
  } finally {
    unregisterSendFn(sessionId);
    clearQueue(sessionId);
  }
});
