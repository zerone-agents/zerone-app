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
  getAutoSteerQueuePreferenceState,
  refreshAutoSteerQueuePreference,
  resetAutoSteerQueuePreferenceForTest,
  setAutoSteerQueuePreferenceSnapshot,
  useAutoSteerQueuePreference,
  useAutoSteerQueuePreferenceState,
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
  const win = Object.assign(new EventTarget(), {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  });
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
  assert.match(settings, /useAutoSteerQueuePreferenceState/);
  assert.match(settings, /auto_steer_queue: checked \? "" : "false"/);
  assert.match(settings, /settings\.autoSteerQueue/);
  assert.match(settings, /settings\.autoSteerQueueDesc/);
  assert.match(settings, /checked=\{autoSteerQueueState\.loaded && autoSteerQueueState\.enabled\}/);
  assert.match(settings, /disabled=\{!autoSteerQueueState\.loaded\}/);
  assert.match(en, /'settings\.autoSteerQueue':/);
  assert.match(en, /'settings\.autoSteerQueueDesc':/);
  assert.match(zh, /'settings\.autoSteerQueue':/);
  assert.match(zh, /'settings\.autoSteerQueueDesc':/);
});

test('delayed initial GET keeps loaded=false and prevents Enter from steering past queued items', async (t) => {
  installWindow(t);
  const sessionId = 'auto-steer-delayed-initial-get';
  resetAutoSteerQueuePreferenceForTest({ enabled: true, loaded: false });

  const initialGet = Promise.withResolvers<Response>();
  const steerRequests: string[] = [];

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/settings/app') return initialGet.promise;
    if (url === '/api/chat/steer') {
      steerRequests.push(url);
      return Response.json({});
    }
    return Response.json({});
  });

  let input!: ReturnType<typeof useMessageInput>;
  let prefState = getAutoSteerQueuePreferenceState();

  function Harness() {
    const q = useMessageQueue(sessionId);
    const state = useAutoSteerQueuePreferenceState();
    const m = useMessageInput({
      sessionId,
      isStreaming: true,
      queuedMessages: q.queue,
      onCancelQueued: q.cancelMessage,
      onSteerQueued: q.steerQueuedMessage,
      onSend: async () => {},
    });
    useEffect(() => {
      input = m;
      prefState = state;
    }, [m, state]);
    return null;
  }

  const fakeEvent = { preventDefault() {} } as FormEvent<HTMLFormElement>;
  let root!: ReactTestRenderer;
  try {
    await act(async () => {
      root = create(createElement(Harness));
    });
    assert.equal(prefState.loaded, false);

    // Earlier Ctrl/Cmd+Enter message is already queued
    await act(async () => {
      await input.handleSubmit({ text: 'queued-first', files: [] }, fakeEvent, { queueOnly: true });
      await input.handleSubmit({ text: 'enter-while-loading', files: [] }, fakeEvent);
    });

    // While initial GET is pending, Enter must stay queued without steering or reordering
    assert.deepEqual(getQueue(sessionId).map((m) => m.content), ['queued-first', 'enter-while-loading']);
    assert.equal(getQueue(sessionId)[1].steerOrder, undefined);
    assert.equal(steerRequests.length, 0);

    // Initial GET resolves with saved 'false'
    await act(async () => {
      initialGet.resolve(Response.json({ settings: { [AUTO_STEER_QUEUE_SETTING_KEY]: 'false' } }));
    });
    assert.deepEqual(getAutoSteerQueuePreferenceState(), { enabled: false, loaded: true });

    await act(async () => {
      await input.handleSubmit({ text: 'enter-after-loaded-false', files: [] }, fakeEvent);
    });
    assert.equal(steerRequests.length, 0);
    assert.deepEqual(getQueue(sessionId).map((m) => m.content), [
      'queued-first',
      'enter-while-loading',
      'enter-after-loaded-false',
    ]);

    // When loaded with key unset, default remains true and Enter auto-steers
    const unsetGet = Promise.withResolvers<Response>();
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url === '/api/settings/app') return unsetGet.promise;
      if (url === '/api/chat/steer') {
        steerRequests.push(url);
        return Response.json({});
      }
      return Response.json({});
    });
    resetAutoSteerQueuePreferenceForTest({ enabled: true, loaded: false });
    await act(async () => {
      const pending = refreshAutoSteerQueuePreference();
      unsetGet.resolve(Response.json({ settings: {} }));
      await pending;
    });
    assert.deepEqual(getAutoSteerQueuePreferenceState(), { enabled: true, loaded: true });

    await act(async () => {
      await input.handleSubmit({ text: 'enter-when-unset-default-true', files: [] }, fakeEvent);
    });
    assert.equal(steerRequests.length, 1);
    const steeredMsg = getQueue(sessionId).find((m) => m.content === 'enter-when-unset-default-true');
    assert.notEqual(steeredMsg?.steerOrder, undefined);
  } finally {
    await act(async () => root?.unmount());
    clearQueue(sessionId);
    resetAutoSteerQueuePreferenceForTest(true);
  }
});

test('stale in-flight GET returning true cannot overwrite a newer saved false', async (t) => {
  installWindow(t);
  const sessionId = 'auto-steer-stale-get-race';
  resetAutoSteerQueuePreferenceForTest({ enabled: true, loaded: false });

  const staleGet = Promise.withResolvers<Response>();
  const freshGet = Promise.withResolvers<Response>();
  let getCount = 0;
  const steerRequests: string[] = [];

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/settings/app') {
      getCount += 1;
      return getCount === 1 ? staleGet.promise : freshGet.promise;
    }
    if (url === '/api/chat/steer') {
      steerRequests.push(url);
      return Response.json({});
    }
    return Response.json({});
  });

  let input!: ReturnType<typeof useMessageInput>;

  function Harness() {
    const q = useMessageQueue(sessionId);
    const m = useMessageInput({
      sessionId,
      isStreaming: true,
      queuedMessages: q.queue,
      onCancelQueued: q.cancelMessage,
      onSteerQueued: q.steerQueuedMessage,
      onSend: async () => {},
    });
    useEffect(() => {
      input = m;
    }, [m]);
    return null;
  }

  const fakeEvent = { preventDefault() {} } as FormEvent<HTMLFormElement>;
  let root!: ReactTestRenderer;
  try {
    await act(async () => {
      root = create(createElement(Harness));
    });
    assert.equal(getCount, 1);

    // User toggles OFF and saves while the stale GET is still in flight
    await act(async () => {
      setAutoSteerQueuePreferenceSnapshot(false);
      window.dispatchEvent(new Event(AUTO_STEER_QUEUE_PREFERENCE_CHANGED_EVENT));
    });
    assert.deepEqual(getAutoSteerQueuePreferenceState(), { enabled: false, loaded: true });
    // Event-triggered refresh must start a new GET instead of reusing the stale request
    assert.equal(getCount, 2);

    // Now the stale GET arrives late with true — it must be ignored
    await act(async () => {
      staleGet.resolve(Response.json({ settings: { [AUTO_STEER_QUEUE_SETTING_KEY]: 'true' } }));
    });
    assert.deepEqual(getAutoSteerQueuePreferenceState(), { enabled: false, loaded: true });

    // Next Enter must stay queued without steering
    await act(async () => {
      await input.handleSubmit({ text: 'after-stale-get', files: [] }, fakeEvent);
    });
    assert.equal(steerRequests.length, 0);
    assert.equal(getQueue(sessionId)[0].steerOrder, undefined);

    // Fresh GET resolves with saved 'false' cleanly
    await act(async () => {
      freshGet.resolve(Response.json({ settings: { [AUTO_STEER_QUEUE_SETTING_KEY]: 'false' } }));
    });
    assert.deepEqual(getAutoSteerQueuePreferenceState(), { enabled: false, loaded: true });
  } finally {
    await act(async () => root?.unmount());
    clearQueue(sessionId);
    resetAutoSteerQueuePreferenceForTest(true);
  }
});

test('GeneralSection stays synced with shared snapshot across remount during in-flight PUT', async (t) => {
  installWindow(t);
  const { GeneralSection } = await import('../../components/settings/GeneralSection');
  const sessionId = 'auto-steer-remount-put-race';
  resetAutoSteerQueuePreferenceForTest({ enabled: true, loaded: true });

  const pendingPut = Promise.withResolvers<Response>();
  const remountGet = Promise.withResolvers<Response>();
  const steerRequests: string[] = [];

  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/settings/app' && init?.method === 'PUT') {
      return pendingPut.promise;
    }
    if (url === '/api/settings/app') {
      return remountGet.promise;
    }
    if (url === '/api/chat/steer') {
      steerRequests.push(url);
      return Response.json({});
    }
    return Response.json({});
  });

  let input!: ReturnType<typeof useMessageInput>;
  function InputHarness() {
    const q = useMessageQueue(sessionId);
    const m = useMessageInput({
      sessionId,
      isStreaming: true,
      queuedMessages: q.queue,
      onCancelQueued: q.cancelMessage,
      onSteerQueued: q.steerQueuedMessage,
      onSend: async () => {},
    });
    useEffect(() => {
      input = m;
    }, [m]);
    return null;
  }

  const findAutoSteerSwitch = (renderer: ReactTestRenderer) =>
    renderer.root.findAllByType('button').find((b) => b.props.role === 'switch' && b.props['aria-label'] === 'settings.autoSteerQueue');

  let settingsRoot!: ReactTestRenderer;
  let inputRoot!: ReactTestRenderer;
  try {
    await act(async () => {
      settingsRoot = create(createElement(GeneralSection));
      inputRoot = create(createElement(InputHarness));
    });

    const initialSwitch = findAutoSteerSwitch(settingsRoot);
    assert.ok(initialSwitch);
    assert.equal(initialSwitch.props['aria-checked'], true);
    assert.equal(initialSwitch.props.disabled, false);

    // Click to toggle OFF; PUT stays in flight
    let togglePromise!: Promise<void>;
    await act(async () => {
      togglePromise = initialSwitch.props.onClick({
        preventDefault() {},
        stopPropagation() {},
        isPropagationStopped: () => false,
      });
    });

    // Navigate away and back (unmount + remount GeneralSection) while PUT is still pending
    await act(async () => { settingsRoot.unmount(); });
    await act(async () => { settingsRoot = create(createElement(GeneralSection)); });

    // Old PUT finishes and advances generation
    await act(async () => {
      pendingPut.resolve(Response.json({ success: true }));
      await togglePromise;
    });

    // Remount's GET resolves later (even if it returns false or stale true)
    await act(async () => {
      remountGet.resolve(Response.json({ settings: { [AUTO_STEER_QUEUE_SETTING_KEY]: 'true' } }));
    });

    const remountedSwitch = findAutoSteerSwitch(settingsRoot);
    assert.ok(remountedSwitch);
    assert.equal(remountedSwitch.props['aria-checked'], false);
    assert.deepEqual(getAutoSteerQueuePreferenceState(), { enabled: false, loaded: true });

    // Enter must only queue without steering
    const fakeEvent = { preventDefault() {} } as FormEvent<HTMLFormElement>;
    await act(async () => {
      await input.handleSubmit({ text: 'after-remount-put', files: [] }, fakeEvent);
    });
    assert.equal(steerRequests.length, 0);
    assert.equal(getQueue(sessionId)[0].steerOrder, undefined);
  } finally {
    await act(async () => {
      settingsRoot?.unmount();
      inputRoot?.unmount();
    });
    clearQueue(sessionId);
    resetAutoSteerQueuePreferenceForTest(true);
  }
});

test('GeneralSection handles GET 503 without falsely showing auto-steer as enabled', async (t) => {
  installWindow(t);
  const { GeneralSection } = await import('../../components/settings/GeneralSection');

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/settings/app') {
      return new Response('Service Unavailable', { status: 503 });
    }
    return Response.json({});
  });

  const findAutoSteerSwitch = (renderer: ReactTestRenderer) =>
    renderer.root.findAllByType('button').find((b) => b.props.role === 'switch' && b.props['aria-label'] === 'settings.autoSteerQueue');

  let root!: ReactTestRenderer;
  try {
    // Case A: Already confirmed false -> remains false after 503
    resetAutoSteerQueuePreferenceForTest({ enabled: false, loaded: true });
    await act(async () => {
      root = create(createElement(GeneralSection));
    });
    await act(async () => {
      await refreshAutoSteerQueuePreference();
    });
    let toggle = findAutoSteerSwitch(root);
    assert.ok(toggle);
    assert.equal(toggle.props['aria-checked'], false);
    assert.equal(toggle.props.disabled, false);
    assert.deepEqual(getAutoSteerQueuePreferenceState(), { enabled: false, loaded: true });

    // Case B: Initially unconfirmed -> remains loaded=false, unchecked and disabled on 503
    await act(async () => { root.unmount(); });
    resetAutoSteerQueuePreferenceForTest({ enabled: true, loaded: false });
    await act(async () => {
      root = create(createElement(GeneralSection));
    });
    toggle = findAutoSteerSwitch(root);
    assert.ok(toggle);
    assert.equal(toggle.props['aria-checked'], false);
    assert.equal(toggle.props.disabled, true);
    assert.deepEqual(getAutoSteerQueuePreferenceState(), { enabled: true, loaded: false });
  } finally {
    await act(async () => root?.unmount());
    resetAutoSteerQueuePreferenceForTest(true);
  }
});
