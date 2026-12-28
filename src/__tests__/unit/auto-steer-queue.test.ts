import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement, useEffect, type FormEvent } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import {
  PromptInput,
  PromptInputTextarea,
  type PromptInputMessage,
  type PromptInputSubmitMeta,
} from '../../components/ai-elements/prompt-input';
import { MessageQueue } from '../../components/chat/MessageQueue';
import {
  AUTO_STEER_QUEUE_PREFERENCE_CHANGED_EVENT,
  AUTO_STEER_QUEUE_SETTING_KEY,
  getAutoSteerQueuePreference,
  refreshAutoSteerQueuePreference,
  resetAutoSteerQueuePreferenceForTest,
  setAutoSteerQueuePreferenceSnapshot,
  useAutoSteerQueuePreference,
} from '../../hooks/useAutoSteerQueuePreference';
import { useMessageInput } from '../../hooks/useMessageInput';
import { useMessageQueue } from '../../hooks/useMessageQueue';
import { shouldSteerOnSubmit } from '../../lib/message-input-logic';
import { clearQueue, getQueue } from '../../lib/message-queue';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('shouldSteerOnSubmit covers streaming, setting, and modifier combinations', () => {
  assert.equal(shouldSteerOnSubmit({ isStreaming: false, autoSteerQueue: true }), false);
  assert.equal(shouldSteerOnSubmit({ isStreaming: false, autoSteerQueue: false }), false);
  assert.equal(shouldSteerOnSubmit({ isStreaming: true, autoSteerQueue: true }), true);
  assert.equal(shouldSteerOnSubmit({ isStreaming: true, autoSteerQueue: true, queueOnlyModifier: false }), true);
  assert.equal(shouldSteerOnSubmit({ isStreaming: true, autoSteerQueue: true, queueOnlyModifier: true }), false);
  assert.equal(shouldSteerOnSubmit({ isStreaming: true, autoSteerQueue: false }), false);
  assert.equal(shouldSteerOnSubmit({ isStreaming: true, autoSteerQueue: false, queueOnlyModifier: false }), false);
  assert.equal(shouldSteerOnSubmit({ isStreaming: true, autoSteerQueue: false, queueOnlyModifier: true }), false);
});

function installWindow(t: test.TestContext): EventTarget {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const win = new EventTarget();
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true });
  t.after(() => {
    if (prev) Object.defineProperty(globalThis, 'window', prev);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return win;
}

test('auto-steer queue preference defaults to true and reacts immediately across subscribers', async (t) => {
  installWindow(t);
  resetAutoSteerQueuePreferenceForTest(true);
  let remoteValue: string | undefined = undefined;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, '/api/settings/app');
    return Response.json({
      settings: remoteValue === undefined ? {} : { [AUTO_STEER_QUEUE_SETTING_KEY]: remoteValue },
    });
  });

  assert.equal(getAutoSteerQueuePreference(), true);

  let seenA = true;
  let seenB = true;
  function ReaderA() {
    const value = useAutoSteerQueuePreference();
    useEffect(() => { seenA = value; }, [value]);
    return null;
  }
  function ReaderB() {
    const value = useAutoSteerQueuePreference();
    useEffect(() => { seenB = value; }, [value]);
    return null;
  }

  let root!: ReactTestRenderer;
  try {
    await act(async () => {
      root = create(createElement('div', null, createElement(ReaderA), createElement(ReaderB)));
    });
    assert.equal(seenA, true);
    assert.equal(seenB, true);

    // Direct snapshot update takes effect immediately across all subscribers
    await act(async () => {
      setAutoSteerQueuePreferenceSnapshot(false);
    });
    assert.equal(seenA, false);
    assert.equal(seenB, false);

    // Event-driven refresh reads the updated backend value
    remoteValue = '';
    await act(async () => {
      window.dispatchEvent(new Event(AUTO_STEER_QUEUE_PREFERENCE_CHANGED_EVENT));
      await refreshAutoSteerQueuePreference();
    });
    assert.equal(seenA, true);
    assert.equal(seenB, true);

    remoteValue = 'false';
    await act(async () => {
      await refreshAutoSteerQueuePreference();
    });
    assert.equal(seenA, false);
    assert.equal(seenB, false);
  } finally {
    await act(async () => root?.unmount());
    resetAutoSteerQueuePreferenceForTest(true);
  }
});

test('PromptInputTextarea maps Enter, Ctrl/Cmd+Enter, Shift+Enter, IME, and disabled submit accurately', async () => {
  const received: Array<{ text: string; meta?: PromptInputSubmitMeta }> = [];
  let submitDisabled = false;
  const dataset: Record<string, string> = {};
  let submitCount = 0;
  let root!: ReactTestRenderer;
  let capturedOnSubmit!: (
    msg: PromptInputMessage,
    e: FormEvent<HTMLFormElement>,
    meta?: PromptInputSubmitMeta,
  ) => void;

  const form: {
    dataset: Record<string, string>;
    querySelector: (selector: string) => { disabled: boolean } | null;
    requestSubmit: () => void;
  } = {
    dataset,
    querySelector: (selector) => (selector === 'button[type="submit"]' ? { disabled: submitDisabled } : null),
    requestSubmit: () => {
      submitCount++;
      const queueOnly = form.dataset.submitIntent === 'queue';
      delete form.dataset.submitIntent;
      capturedOnSubmit(
        { text: 'hello', files: [] },
        { preventDefault() {}, currentTarget: form as unknown as HTMLFormElement } as FormEvent<HTMLFormElement>,
        queueOnly ? { queueOnly: true } : undefined,
      );
    },
  };

  function Harness() {
    capturedOnSubmit = (msg, _e, meta) => {
      received.push({ text: msg.text, meta });
    };
    return createElement(
      PromptInput,
      { onSubmit: capturedOnSubmit },
      createElement(PromptInputTextarea, { defaultValue: 'hello' }),
    );
  }

  try {
    await act(async () => {
      root = create(createElement(Harness));
    });
    const textarea = root.root.findByType('textarea');

    const fireKey = (opts: {
      key: string;
      shiftKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      isComposing?: boolean;
    }) => {
      let prevented = false;
      act(() => {
        textarea.props.onKeyDown({
          key: opts.key,
          shiftKey: Boolean(opts.shiftKey),
          ctrlKey: Boolean(opts.ctrlKey),
          metaKey: Boolean(opts.metaKey),
          nativeEvent: { isComposing: Boolean(opts.isComposing) },
          defaultPrevented: false,
          preventDefault() {
            prevented = true;
            this.defaultPrevented = true;
          },
          currentTarget: { form },
        });
      });
      return prevented;
    };

    // Plain Enter: default submit (no queueOnly)
    assert.equal(fireKey({ key: 'Enter' }), true);
    assert.deepEqual(received.at(-1), { text: 'hello', meta: undefined });

    // Ctrl+Enter: queueOnly
    assert.equal(fireKey({ key: 'Enter', ctrlKey: true }), true);
    assert.deepEqual(received.at(-1), { text: 'hello', meta: { queueOnly: true } });

    // Cmd+Enter: queueOnly
    assert.equal(fireKey({ key: 'Enter', metaKey: true }), true);
    assert.deepEqual(received.at(-1), { text: 'hello', meta: { queueOnly: true } });

    // Shift+Enter: newline, no submit
    assert.equal(fireKey({ key: 'Enter', shiftKey: true }), false);
    assert.equal(submitCount, 3);

    // IME composing: no submit, no stale dataset intent
    assert.equal(fireKey({ key: 'Enter', ctrlKey: true, isComposing: true }), false);
    assert.equal(submitCount, 3);
    assert.equal(dataset.submitIntent, undefined);

    // Disabled submit button with Ctrl+Enter: no submit, no stale dataset intent
    submitDisabled = true;
    assert.equal(fireKey({ key: 'Enter', ctrlKey: true }), true);
    assert.equal(submitCount, 3);
    assert.equal(dataset.submitIntent, undefined);

    // Re-enable and simulate button click (no keydown)
    submitDisabled = false;
    form.requestSubmit();
    assert.deepEqual(received.at(-1), { text: 'hello', meta: undefined });
  } finally {
    await act(async () => root?.unmount());
  }
});

test('useMessageInput + useMessageQueue enforces auto-steer setting, manual steer, and non-streaming send', async (t) => {
  installWindow(t);
  const sessionId = 'auto-steer-behavior';
  resetAutoSteerQueuePreferenceForTest(true);
  const steerRequests: string[] = [];
  const directSends: string[] = [];

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/settings/app') {
      return Response.json({ settings: { [AUTO_STEER_QUEUE_SETTING_KEY]: getAutoSteerQueuePreference() ? '' : 'false' } });
    }
    if (url === '/api/chat/steer') {
      steerRequests.push(url);
      return Response.json({});
    }
    return Response.json({});
  });

  let input!: ReturnType<typeof useMessageInput>;
  let queueState!: ReturnType<typeof useMessageQueue>;

  function Harness({ isStreaming }: { isStreaming: boolean }) {
    const q = useMessageQueue(sessionId);
    const m = useMessageInput({
      sessionId,
      isStreaming,
      queuedMessages: q.queue,
      onCancelQueued: q.cancelMessage,
      onSteerQueued: q.steerQueuedMessage,
      onSend: async (content) => {
        directSends.push(content);
      },
    });
    useEffect(() => {
      input = m;
      queueState = q;
    }, [m, q]);
    return createElement(MessageQueue, {
      queue: q.queue,
      onCancel: q.cancelMessage,
      onSteer: q.steerQueuedMessage,
    });
  }

  const fakeEvent = { preventDefault() {} } as FormEvent<HTMLFormElement>;
  let root!: ReactTestRenderer;
  try {
    await act(async () => {
      root = create(createElement(Harness, { isStreaming: true }));
    });

    // 1. Default ON: plain Enter enqueues + immediately steers
    await act(async () => {
      await input.handleSubmit({ text: 'msg-enter-on', files: [] }, fakeEvent);
    });
    assert.equal(getQueue(sessionId).length, 1);
    assert.notEqual(getQueue(sessionId)[0].steerOrder, undefined);
    assert.equal(steerRequests.length, 1);

    // 2. Default ON: Ctrl/Cmd+Enter only enqueues (does not steer)
    await act(async () => {
      await input.handleSubmit({ text: 'msg-ctrl-on', files: [] }, fakeEvent, { queueOnly: true });
    });
    const ctrlMsg = getQueue(sessionId).find((m) => m.content === 'msg-ctrl-on');
    assert.ok(ctrlMsg);
    assert.equal(ctrlMsg.steerOrder, undefined);
    assert.equal(steerRequests.length, 1);

    // 3. Toggle OFF live (without remount): Enter & Ctrl/Cmd+Enter both only enqueue
    await act(async () => {
      setAutoSteerQueuePreferenceSnapshot(false);
    });
    await act(async () => {
      await input.handleSubmit({ text: 'msg-enter-off', files: [] }, fakeEvent);
      await input.handleSubmit({ text: 'msg-ctrl-off', files: [] }, fakeEvent, { queueOnly: true });
    });
    const enterOffMsg = getQueue(sessionId).find((m) => m.content === 'msg-enter-off');
    const ctrlOffMsg = getQueue(sessionId).find((m) => m.content === 'msg-ctrl-off');
    assert.ok(enterOffMsg);
    assert.ok(ctrlOffMsg);
    assert.equal(enterOffMsg.steerOrder, undefined);
    assert.equal(ctrlOffMsg.steerOrder, undefined);
    assert.equal(steerRequests.length, 1);

    // 4. Manual Steer button still works when auto-steer is OFF
    const steerButtons = root.root.findAllByType('button').filter((b) => b.props['aria-label'] === 'chat.queue.steer');
    const enterOffIdx = queueState.queue.findIndex((m) => m.id === enterOffMsg.id);
    assert.ok(enterOffIdx >= 0);
    await act(async () => {
      steerButtons[enterOffIdx].props.onClick();
    });
    assert.notEqual(getQueue(sessionId).find((m) => m.id === enterOffMsg.id)?.steerOrder, undefined);
    assert.equal(steerRequests.length, 2);

    // 5. Non-streaming sends directly without enqueuing or steering
    await act(async () => {
      root.update(createElement(Harness, { isStreaming: false }));
    });
    await act(async () => {
      await input.handleSubmit({ text: 'direct-msg', files: [] }, fakeEvent);
    });
    assert.deepEqual(directSends, ['direct-msg']);
    assert.equal(steerRequests.length, 2);
  } finally {
    await act(async () => root?.unmount());
    clearQueue(sessionId);
    resetAutoSteerQueuePreferenceForTest(true);
  }
});

test('Settings API, GeneralSection, and i18n wire auto_steer_queue consistently', () => {
  const rootDir = process.cwd();
  const route = fs.readFileSync(path.join(rootDir, 'src/app/api/settings/app/route.ts'), 'utf8');
  const settings = fs.readFileSync(path.join(rootDir, 'src/components/settings/GeneralSection.tsx'), 'utf8');
  const en = fs.readFileSync(path.join(rootDir, 'src/i18n/en.ts'), 'utf8');
  const zh = fs.readFileSync(path.join(rootDir, 'src/i18n/zh.ts'), 'utf8');

  assert.match(route, /'auto_steer_queue'/);
  assert.match(settings, /auto_steer_queue !== "false"/);
  assert.match(settings, /auto_steer_queue: checked \? "" : "false"/);
  assert.match(settings, /settings\.autoSteerQueue/);
  assert.match(settings, /settings\.autoSteerQueueDesc/);
  assert.match(en, /'settings\.autoSteerQueue':/);
  assert.match(en, /'settings\.autoSteerQueueDesc':/);
  assert.match(zh, /'settings\.autoSteerQueue':/);
  assert.match(zh, /'settings\.autoSteerQueueDesc':/);
});
