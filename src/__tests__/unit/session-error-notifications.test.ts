import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppRouterContext } from '../../hooks/useAppRouter';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';
import { I18nContext } from '../../components/layout/I18nProvider';
import { useSessionNotifications } from '../../hooks/useSessionNotifications';
import { getStreamRegistry } from '../../lib/stream-registry';
import { notifySessionSignal, clearSessionStreamStore } from '../../lib/session-stream-store';
import { clearQueue, type NotificationItem } from '../../lib/notification-queue';
import { clearAllSessionCache } from '../../lib/session-cache';
import { translate, type TranslationKey } from '../../i18n';
import type { AgentRuntimeEvent } from '../../types';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalFetch = globalThis.fetch;
const noop = () => {};
const router: AppRouter = {
  back: noop,
  forward: noop,
  refresh: noop,
  push: () => true,
  replace: () => true,
  prefetch: noop,
  confirm: () => null,
};
const nativeNotifications: Array<{ title: string; body: string; sessionId: string }> = [];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  nativeNotifications.length = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { electronAPI: { notification: {
    show: async (notification: typeof nativeNotifications[number]) => { nativeNotifications.push(notification); },
  } } } });
  globalThis.fetch = async () => Response.json({ session: { title: 'Test session', project_name: 'Test project' } });
});

afterEach(() => {
  getStreamRegistry().dispose();
  clearSessionStreamStore();
  clearAllSessionCache();
  clearQueue();
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

const diagnostics = 'DIAGNOSTIC_ONLY_'.repeat(90);
const persistenceError = JSON.stringify({
  errorCode: 'chat.error.persistenceFailed',
  actionHintCode: 'chat.error.persistenceFailedHint',
  category: 'SESSION_PERSISTENCE_ERROR',
  rawMessage: `WriteNotAuthorizedError: fencing: lease expired or identity mismatch ${diagnostics}`,
  details: diagnostics,
});
const cases: Array<{
  name: string;
  event: AgentRuntimeEvent;
  terminal: boolean;
  label: TranslationKey;
  body?: string;
  bodyKey?: TranslationKey;
  snapshotError?: string;
}> = [
  {
    name: 'truncated response', terminal: true, label: 'notification.failed', bodyKey: 'chat.error.responseInterrupted',
    event: { type: 'result', data: JSON.stringify({ subtype: 'success', is_error: false, truncated: true }) },
    snapshotError: JSON.stringify({ errorCode: 'chat.error.responseInterrupted' }),
  },
  {
    name: 'persistence error with long diagnostics', terminal: true, label: 'notification.failed', bodyKey: 'chat.error.persistenceFailed',
    event: { type: 'error', data: persistenceError }, snapshotError: persistenceError,
  },
  {
    name: 'normal completion', terminal: true, label: 'notification.completed', bodyKey: 'notification.completed',
    event: { type: 'result', data: JSON.stringify({ subtype: 'success', is_error: false }) },
  },
  {
    name: 'permission request', terminal: false, label: 'notification.permissionRequest', body: 'Bash: Confirm command',
    event: { type: 'permission_request', data: JSON.stringify({ permissionRequestId: 'permission-1', toolName: 'Bash', toolInput: { command: 'pwd' }, description: 'Confirm command' }) },
  },
  {
    name: 'user question', terminal: false, label: 'notification.userQuestion', body: 'Which workspace should be used?',
    event: { type: 'user_question', data: JSON.stringify({ questionId: 'question-1', question: 'Which workspace should be used?' }) },
  },
];

for (const locale of ['zh', 'en'] as const) for (const scenario of cases) {
  test(`${locale} notifications render ${scenario.name} through the real registry signal and hook`, async () => {
    const sessionId = crypto.randomUUID();
    const registry = getStreamRegistry();
    let source!: ReadableStreamDefaultController<AgentRuntimeEvent>;
    const { collectorStream, generation } = registry.register(sessionId, () => new ReadableStream({ start(controller) {
      source = controller;
      controller.enqueue(scenario.event);
      if (scenario.terminal) controller.close();
    } }), { sdkSessionId: '' });
    const reader = collectorStream.getReader();
    await reader.read();
    if (scenario.terminal) await generation.terminalObserved;
    else await new Promise<void>(resolve => setImmediate(resolve));
    const signals = registry.getSignals(sessionId, generation.generationId);
    assert.equal(signals.length, 1);
    let current: NotificationItem | null = null;
    function Harness() {
      const { currentNotification } = useSessionNotifications('a-different-active-session');
      useEffect(() => { current = currentNotification; }, [currentNotification]);
      return null;
    }
    const i18n = { locale, setLocale: noop, t: (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params) };
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(AppRouterContext.Provider, { value: router },
      createElement(I18nContext.Provider, { value: i18n }, createElement(Harness)))); });
    try {
      await act(async () => { notifySessionSignal(signals[0]); });
      assert.equal(nativeNotifications.length, 1);
      const native = nativeNotifications[0];
      const expected = scenario.bodyKey ? translate(locale, scenario.bodyKey) : scenario.body!;
      assert.equal(native.title, translate(locale, scenario.label));
      assert.equal(native.body, expected);
      assert.ok(native.body.length <= 512);
      assert.doesNotMatch(native.body, /"errorCode"|"rawMessage"|"category"|DIAGNOSTIC_ONLY_/);
      assert.ok(current);
      assert.equal((current as NotificationItem).summary, native.body);
      if (scenario.snapshotError) {
        assert.deepEqual(signals[0].failure, { errorCode: scenario.bodyKey },
          'Control notifications carry a locale-neutral primary error, not rendered diagnostics');
        assert.equal(signals[0].preview, undefined);
        assert.equal(registry.getSnapshot(sessionId, generation.generationId)?.error, scenario.snapshotError,
          'Notification projection must not trim or translate the diagnostic snapshot');
        assert.doesNotMatch(JSON.stringify(signals[0]), /DIAGNOSTIC_ONLY_/,
          'Long diagnostics must not enter bounded control notifications');
      } else {
        assert.equal(signals[0].failure, undefined);
      }
    } finally {
      await act(async () => root.unmount());
      if (!scenario.terminal) source.close();
      await reader.cancel();
      await generation.terminalObserved;
    }
  });
}
