import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement, useEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
import * as sessionCache from '../../lib/session-cache';
import type { Message } from '../../types';
import type { StartStreamParams } from '../../lib/stream-session-manager';

const nodeRequire = createRequire(import.meta.url);
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
const timers = new Map<number, () => void>();
let timerSequence = 0;

function loadHook<T>(entry: string, overrides: Record<string, unknown>): T {
  const { outputFiles } = buildSync({ entryPoints: [entry], bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['react', ...Object.keys(overrides)] });
  const loaded = { exports: {} as T };
  new Function('module', 'exports', 'require', outputFiles[0].text)(loaded, loaded.exports,
    (id: string) => id in overrides ? overrides[id] : nodeRequire(id));
  return loaded.exports;
}

afterEach(() => {
  sessionCache.clearAllSessionCache();
  timers.clear();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalStorage) Object.defineProperty(globalThis, 'sessionStorage', originalStorage);
  else Reflect.deleteProperty(globalThis, 'sessionStorage');
});

test('a disabled sender cannot clear a snapshot, add input, or start a model request', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'window', { value: { dispatchEvent: () => true }, configurable: true });
  const starts: StartStreamParams[] = [];
  let clears = 0;
  const { useChatSendMessage } = loadHook<typeof import('../../hooks/useChatSendMessage')>(
    'src/hooks/useChatSendMessage.ts', {
      '@/lib/session-cache': sessionCache,
      '@/lib/stream-session-manager': {
        isStreamActive: () => false,
        clearSnapshot: () => { clears++; },
        startStream: async (params: StartStreamParams) => { starts.push(params); return true; },
      },
    });
  let send!: ReturnType<typeof useChatSendMessage>['sendMessage'];
  let visible: Message[] = [];
  const notices = { current: ['keep this notice'] };
  let root!: ReactTestRenderer;
  function Harness({ enabled }: { enabled: boolean }) {
    const [messages, setMessages] = useState<Message[]>([]);
    const { sendMessage } = useChatSendMessage({ sessionId: 'ready-session', mode: 'code', currentModel: 'expected-model',
      currentProviderId: 'expected-provider', selectedEffort: undefined, handleModeChange: () => {},
      pendingImageNoticesRef: notices, messages, setMessages, enabled });
    useEffect(() => { visible = messages; send = sendMessage; }, [messages, sendMessage]);
    return null;
  }
  try {
    await act(async () => { root = create(createElement(Harness, { enabled: false })); });
    let accepted = true;
    await act(async () => { accepted = await send('new question'); });
    assert.equal(accepted, false);
    assert.equal(clears, 0);
    assert.equal(starts.length, 0);
    assert.deepEqual(visible, []);
    assert.deepEqual(sessionCache.getPendingUserMessages('ready-session'), []);
    assert.deepEqual(notices.current, ['keep this notice']);

    await act(async () => { root.update(createElement(Harness, { enabled: true })); });
    await act(async () => { accepted = await send('new question'); });
    assert.equal(accepted, true);
    assert.equal(clears, 1);
    assert.equal(starts.length, 1);
    assert.equal(starts[0].model, 'expected-model');
    assert.equal(visible.length, 1);
    assert.equal(sessionCache.getPendingUserMessages('ready-session').length, 1);

    const registeredSend = send;
    await act(async () => { root.update(createElement(Harness, { enabled: false })); });
    await act(async () => { accepted = await registeredSend('stale widget callback'); });
    assert.equal(accepted, false);
    assert.equal(clears, 1);
    assert.equal(starts.length, 1);
    assert.equal(visible.length, 1);
    assert.equal(sessionCache.getPendingUserMessages('ready-session').length, 1);
  } finally { if (root) await act(async () => root.unmount()); }
});

test('disabled input rejects compact and undo even through an earlier command callback', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
  const commands: string[] = [];
  const localMessages: Message[] = [];
  const { useMessageInput } = loadHook<typeof import('../../hooks/useMessageInput')>(
    'src/hooks/useMessageInput.ts', {
      '@/hooks/useTranslation': { useTranslation: () => ({ t: (key: string) => key }) },
      '@/hooks/useRemoteAgents': { useRemoteAgents: () => ({ agents: [], resolveName: () => '' }) },
      '@/hooks/useProviderModels': { useProviderModels: () => ({ providerGroups: [], modelOptions: [], currentProviderIdValue: '' }) },
      '@/hooks/useAutoSteerQueuePreference': {
        useAutoSteerQueuePreference: () => true,
        useAutoSteerQueuePreferenceState: () => ({ enabled: true, loaded: true }),
      },
      '@/lib/stream-session-manager': { isStreamActive: () => false },
      '@/lib/compact-trigger': { triggerCompact: () => { commands.push('compact'); } },
    });
  const messages: Message[] = [{ id: 'user', session_id: 'commands', role: 'user', content: 'hello',
    created_at: '2026-12-03T00:00:00.000Z', _rowid: 1,
    sources: [{ sessionId: 'commands', branchId: 'main', messageId: 'user', recordId: 'user-v1' }] }];
  let input!: ReturnType<typeof useMessageInput>;
  let root!: ReactTestRenderer;
  function Harness({ disabled }: { disabled: boolean }) {
    const result = useMessageInput({ disabled, sessionId: 'commands', messages, onSend: () => {},
      onRollback: () => { commands.push('undo'); }, onLocalUserMessage: message => localMessages.push(message) });
    useEffect(() => { input = result; }, [result]);
    return null;
  }
  const compact = { label: 'compact', value: '/compact', action: 'compact' as const };
  const undo = { label: 'undo', value: '/undo', action: 'undo' as const };
  try {
    await act(async () => { root = create(createElement(Harness, { disabled: true })); });
    await act(async () => {
      input.skillsPopover.insertItem(compact);
      input.executeCompact();
      input.skillsPopover.insertItem(undo);
    });
    assert.equal(input.showCompactConfirm, false);
    assert.equal(commands.length, 0);
    assert.equal(localMessages.length, 0);

    await act(async () => { root.update(createElement(Harness, { disabled: false })); });
    await act(async () => { input.skillsPopover.insertItem(compact); });
    assert.equal(input.showCompactConfirm, true);
    const enabledInput = input;
    await act(async () => { root.update(createElement(Harness, { disabled: true })); });
    await act(async () => { enabledInput.executeCompact(); enabledInput.skillsPopover.insertItem(undo); });
    assert.equal(commands.length, 0);
    assert.equal(localMessages.length, 0);

    await act(async () => { root.update(createElement(Harness, { disabled: false })); });
    await act(async () => { input.executeCompact(); input.skillsPopover.insertItem(undo); });
    assert.deepEqual(commands, ['compact', 'undo']);
    assert.equal(localMessages.length, 1);
  } finally { if (root) await act(async () => root.unmount()); }
});

for (const source of ['storage', 'url'] as const) {
  test(`auto-send preserves ${source} input until history is ready and sends it once`, async t => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const storage = new Map<string, string>();
    const key = 'zerone:pending-msg:auto-session';
    const query = source === 'storage' ? 'pendingMsg=1' : 'content=hello&userPromptAppend=extra';
    if (source === 'storage') storage.set(key, JSON.stringify({ content: 'hello', userPromptAppend: 'extra' }));
    let href = `http://localhost/chat/auto-session?${query}`;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      location: { get href() { return href; } },
      history: { replaceState: (_state: object, _title: string, url: string) => { href = url; } },
    } });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
      getItem: (id: string) => storage.get(id) ?? null,
      removeItem: (id: string) => storage.delete(id),
    } });
    const params = new URLSearchParams(query);
    const { useAutoSendMessage } = loadHook<typeof import('../../hooks/useAutoSendMessage')>(
      'src/hooks/useAutoSendMessage.ts', { 'next/navigation': { useSearchParams: () => params } });
    t.mock.method(globalThis, 'setTimeout', ((callback: () => void) => {
      const id = ++timerSequence; timers.set(id, callback); return id;
    }) as typeof setTimeout);
    t.mock.method(globalThis, 'clearTimeout', ((id: number) => { timers.delete(id); }) as typeof clearTimeout);
    const sends: Array<{ content: string; append?: string }> = [];
    const sendMessageRef = { current: async (content: string, _files?: unknown, append?: string) => {
      sends.push({ content, append }); return true;
    } };
    let root!: ReactTestRenderer;
    function Harness({ enabled }: { enabled: boolean }) {
      useAutoSendMessage({ sessionId: 'auto-session', initialMessagesLength: 0, sendMessageRef, enabled });
      return null;
    }
    const flushTimers = async () => act(async () => {
      const pending = [...timers.values()]; timers.clear(); pending.forEach(callback => callback());
    });
    try {
      await act(async () => { root = create(createElement(Harness, { enabled: false })); });
      await flushTimers();
      assert.deepEqual(sends, []);
      assert.equal(new URL(href).search, `?${query}`);
      if (source === 'storage') assert.ok(storage.has(key));

      await act(async () => { root.update(createElement(Harness, { enabled: true })); });
      // A load error arriving before the dispatch timer must keep the original input recoverable.
      await act(async () => { root.update(createElement(Harness, { enabled: false })); });
      await flushTimers();
      assert.deepEqual(sends, []);
      assert.equal(new URL(href).search, `?${query}`);
      if (source === 'storage') assert.ok(storage.has(key));

      await act(async () => { root.update(createElement(Harness, { enabled: true })); });
      await flushTimers();
      assert.deepEqual(sends, [{ content: 'hello', append: 'extra' }]);
      assert.equal(new URL(href).search, '');
      assert.equal(storage.has(key), false);
      await act(async () => { root.update(createElement(Harness, { enabled: true })); });
      await flushTimers();
      assert.equal(sends.length, 1);
    } finally { if (root) await act(async () => root.unmount()); }
  });
}

test('skill revalidation retains a rejected draft and only consumes submitted attachments on success', async t => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
  const { PromptInput, usePromptInputAttachments } = await import('../../components/ai-elements/prompt-input');
  const { useMessageInput } = loadHook<typeof import('../../hooks/useMessageInput')>(
    'src/hooks/useMessageInput.ts', {
      '@/hooks/useTranslation': { useTranslation: () => ({ t: (key: string) => key }) },
      '@/hooks/useRemoteAgents': { useRemoteAgents: () => ({ agents: [], resolveName: () => '' }) },
      '@/hooks/useProviderModels': { useProviderModels: () => ({ providerGroups: [], modelOptions: [], currentProviderIdValue: '' }) },
      '@/hooks/useAutoSteerQueuePreference': {
        useAutoSteerQueuePreference: () => true,
        useAutoSteerQueuePreferenceState: () => ({ enabled: true, loaded: true }),
      },
      '@/lib/stream-session-manager': { isStreamActive: () => false },
      '@/lib/file-utils': { dataUrlToFileAttachment: async () => ({ id: 'file', name: 'draft.txt', type: 'text/plain', size: 1 }) },
      '@/hooks/useCommandBadge': { useCommandBadge() {
        const [cliBadge, setCliBadge] = useState({ name: 'summary', type: 'skill', skillSourceId: 'original' });
        return { cliBadge, setCliBadge };
      } },
    });
  let input!: ReturnType<typeof useMessageInput>;
  let attachments!: ReturnType<typeof usePromptInputAttachments>;
  let renderer!: ReactTestRenderer;
  let sends = 0;
  function Files() {
    const current = usePromptInputAttachments();
    useEffect(() => { attachments = current; }, [current]);
    return null;
  }
  function Harness() {
    const current = useMessageInput({ sessionId: 'draft', onSend: () => { sends++; } });
    useEffect(() => { input = current; }, [current]);
    return createElement(PromptInput, { onSubmit: current.handleSubmit }, createElement(Files));
  }
  const originalReader = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: class {
    result = 'data:text/plain;base64,MQ==';
    onloadend!: () => void;
    readAsDataURL() { this.onloadend(); }
  } });
  t.after(() => {
    if (originalReader) Object.defineProperty(globalThis, 'FileReader', originalReader);
    else Reflect.deleteProperty(globalThis, 'FileReader');
  });
  const originalFormData = Object.getOwnPropertyDescriptor(globalThis, 'FormData')!;
  Object.defineProperty(globalThis, 'FormData', { configurable: true, value: class { get() { return input.inputValue; } } });
  t.after(() => { Object.defineProperty(globalThis, 'FormData', originalFormData); });
  const pending = Promise.withResolvers<Response>();
  const validating = Promise.withResolvers<void>();
  const response = (id: string) => Response.json({ skills: [{ name: 'summary', skillSourceId: id }] });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => response('replacement'));
  const submit = () => renderer.root.findByType('form').props.onSubmit({
    preventDefault() {}, currentTarget: { elements: { namedItem: () => null } },
  });
  try {
    await act(async () => { renderer = create(createElement(Harness)); });
    await act(async () => {
      input.setInputValue('first');
      attachments.add([new File(['1'], 'draft.txt')]);
    });
    await act(submit);
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(sends, 0);
    assert.equal(input.inputValue, 'first');
    assert.equal(input.cliBadge?.name, 'summary');
    assert.equal(attachments.files.length, 1);
    fetchMock.mock.mockImplementation(async () => { validating.resolve(); return pending.promise; });
    let sending!: Promise<void>;
    await act(async () => {
      sending = submit();
      await Promise.race([validating.promise, sending.then(() => assert.fail('Validation never started'))]);
    });
    await act(async () => {
      input.setInputValue('next');
      attachments.add([new File(['2'], 'next.txt')]);
    });
    await act(async () => { pending.resolve(response('original')); await sending; });
    assert.equal(sends, 1);
    assert.equal(input.inputValue, 'next');
    assert.deepEqual(attachments.files.map(item => item.filename), ['next.txt']);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

for (const scenario of ['already rejected', 'rejected after returning', 'accepted']) {
  test('first skill draft after remount: ' + scenario, async t => {
    const { PromptInput, usePromptInputAttachments } = await import('../../components/ai-elements/prompt-input');
    const { DraftRecovery } = await import('../../components/chat/DraftRecovery');
    const { NextRequest } = await import('next/server');
    const { GET } = await import('../../app/api/files/raw/route');
    const fs = await import('node:fs');
    const path = await import('node:path');
    assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
    const workingDirectory = fs.mkdtempSync(path.join(process.env.ZERONE_DATA_DIR!, 'draft-'));
    const filePath = path.join(workingDirectory, 'notes.txt');
    fs.writeFileSync(filePath, 'notes', { flag: 'wx' });
    const sessionId = 'first-draft';
    const key = 'zerone:pending-msg:' + sessionId;
    const storage = new Map([[key, JSON.stringify({
      content: 'draft text', skillName: 'summary', skillSourceId: 'original',
      files: [{ id: '1', name: 'notes.txt', type: 'text/plain', size: 5, filePath }],
    })]]);
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
      getItem: storage.get.bind(storage), setItem: storage.set.bind(storage), removeItem: storage.delete.bind(storage),
    } });
    let url = new URL('http://localhost/chat/first-draft?pendingMsg=1');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), {
      location: url, history: { replaceState: (_: unknown, title: string, href: string) => { url = new URL(href); } },
    }) });
    t.mock.method(globalThis, 'fetch', async (input: string) => {
      if (input.startsWith('/api/files/secure-attachment?')) return new Response('notes');
      const request = new NextRequest('http://localhost' + input);
      assert.equal(request.nextUrl.searchParams.get('baseDir'), workingDirectory);
      return GET(request);
    });
    const { useAutoSendMessage } = loadHook<typeof import('../../hooks/useAutoSendMessage')>('src/hooks/useAutoSendMessage.ts',
      { 'next/navigation': { useSearchParams: () => url.searchParams } });
    const result = Promise.withResolvers<boolean>();
    const waiting = scenario !== 'already rejected';
    const attempts: string[] = [];
    const sendMessageRef: { current: import('../../types').SendMessageFn } = {
      current: async (text, files, append, display, skill) => {
        attempts.push(skill!.skillSourceId);
        return waiting ? result.promise : false;
      },
    };
    let attachments!: ReturnType<typeof usePromptInputAttachments>;
    const restored: string[] = [];
    const restore = (text: string) => { restored.push(text); };
    function Observe() {
      const value = usePromptInputAttachments();
      useEffect(() => { attachments = value; }, [value]);
      return null;
    }
    function Harness({ editor }: { editor: boolean }) {
      const draft = useAutoSendMessage({ sessionId, initialMessagesLength: editor && waiting ? 1 : 0, sendMessageRef });
      return editor ? createElement(PromptInput, { onSubmit: () => {} },
        createElement(DraftRecovery, { draft, sessionId, workingDirectory, restore }), createElement(Observe)) : null;
    }
    let root!: ReactTestRenderer;
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    try {
      await act(async () => { root = create(createElement(Harness, { editor: false })); });
      await settle();
      assert.deepEqual(attempts, ['original']);
      assert.equal(url.search, '');
      assert.equal(JSON.parse(storage.get(key)!).editOnly, true);
      await act(async () => root.unmount());
      await act(async () => { root = create(createElement(Harness, { editor: true })); });
      await settle();
      if (waiting) {
        assert.deepEqual(restored, []);
        assert.equal(storage.has(key), true);
        await act(async () => result.resolve(scenario === 'accepted'));
        if (scenario === 'accepted') {
          assert.deepEqual(restored, []);
          assert.equal(attachments.files.length, 0);
          assert.equal(storage.has(key), false);
          assert.deepEqual(attempts, ['original']);
          return;
        }
      }
      for (let i = 0; !restored.length && i < 20; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
      assert.deepEqual(attempts, ['original']);
      assert.deepEqual(restored, ['draft text']);
      assert.equal(attachments.files.length, 1);
      const file = (attachments.files[0] as unknown as { file: File }).file;
      assert.equal(file.name, 'notes.txt');
      assert.equal(await file.text(), 'notes');
      assert.equal(storage.has(key), false);
    } finally {
      await act(async () => root?.unmount());
    }
  });
}

test('a delayed attachment cannot replace a new skill, text or file', async t => {
  const { PromptInput, usePromptInputAttachments } = await import('../../components/ai-elements/prompt-input');
  const { DraftRecovery } = await import('../../components/chat/DraftRecovery');
  const response = Promise.withResolvers<Response>();
  const read = t.mock.method(globalThis, 'fetch', async () => new Response('old'));
  read.mock.mockImplementationOnce(() => response.promise);
  const sessionId = 'delayed';
  let accepted = 0;
  const draft = { sessionId, content: 'old question', skillName: 'summary', consume: () => { accepted++; },
    files: [{ id: 'old', name: 'old.txt', size: 3, type: 'text/plain', data: '', filePath: '/work/old.txt' }] };
  let attachments!: ReturnType<typeof usePromptInputAttachments>;
  let edit!: (input: { text: string; skill: string }) => void;
  let visible!: { text: string; skill: string };
  function Editor() {
    const [input, setInput] = useState({ text: '', skill: '' });
    const current = usePromptInputAttachments();
    useEffect(() => { attachments = current; edit = setInput; visible = input; }, [current, input]);
    return createElement(DraftRecovery, { sessionId, draft, hasInput: !!input.text || !!input.skill,
      restore: (text: string) => setInput({ text, skill: '' }) });
  }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(createElement(PromptInput, { onSubmit: () => {} }, createElement(Editor))); });
    assert.equal(read.mock.callCount(), 1);
    await act(async () => { edit({ text: '', skill: '/summary' }); });
    await act(async () => {
      edit({ text: 'request', skill: '/summary' });
      attachments.add([new File(['new'], 'draft.txt', { type: 'text/plain' })]);
    });
    await act(async () => response.resolve(new Response('old')));
    assert.deepEqual(visible, { text: 'request', skill: '/summary' });
    assert.deepEqual(attachments.files.map(file => file.filename), ['draft.txt']);
    assert.equal(accepted, 0);
    await act(async () => {
      attachments.clear();
      edit({ text: '', skill: '' });
    });
    assert.equal(accepted, 1);
    assert.equal(visible.text, 'old question');
    assert.deepEqual(attachments.files.map(file => file.filename), ['old.txt']);
  } finally {
    await act(async () => root?.unmount());
  }
});
