import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppRouterContext } from '../../hooks/useAppRouter';
import { createWorkspaceRouter, type AppRouter } from '../../lib/workspace-navigation/router-facade';
import { I18nContext } from '../../components/layout/I18nProvider';
import { SessionNotification } from '../../components/layout/SessionNotification';
import { useSessionNotifications } from '../../hooks/useSessionNotifications';
import {
  clearQueue,
  dequeueCurrent,
  enqueueNotification,
  getCurrent,
  getQueueSize,
  type NotificationItem,
} from '../../lib/notification-queue';
import { translate, type TranslationKey } from '../../i18n';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalRaf = globalThis.requestAnimationFrame;
const originalCancelRaf = globalThis.cancelAnimationFrame;
const noop = () => {};
const pushedPaths: string[] = [];
const router: AppRouter = {
  back: noop,
  forward: noop,
  refresh: noop,
  push: (href) => {
    pushedPaths.push(href);
    return true;
  },
  replace: () => true,
  prefetch: noop,
  confirm: () => null,
};
const i18n = {
  locale: 'en' as const,
  setLocale: noop,
  t: (key: TranslationKey, params?: Record<string, string | number>) => translate('en', key, params),
};

function makeItem(id: string, sessionId: string, type: NotificationItem['type'] = 'completed'): NotificationItem {
  return {
    id,
    type,
    sessionId,
    sessionTitle: `Title ${sessionId}`,
    projectName: `Project ${sessionId}`,
    summary: `Summary ${id}`,
    timestamp: Date.now(),
  };
}

describe('useSessionNotifications', () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    pushedPaths.length = 0;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { notification: {} } },
    });
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    };
    globalThis.cancelAnimationFrame = noop;
  });

  afterEach(() => {
    clearQueue();
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  it('clears current and queued notifications for activeSessionId while keeping other sessions', async () => {
    const s1Current = makeItem('perm-s1', 's1', 'permission');
    const s1Queued = makeItem('q-s1', 's1', 'question');
    const s2Queued = makeItem('completed-s2', 's2', 'completed');
    const s1Last = makeItem('completed-s1', 's1', 'completed');
    const s3Queued = makeItem('perm-s3', 's3', 'permission');
    let latestCurrent: NotificationItem | null = null;

    function Harness({ activeSessionId }: { activeSessionId: string }) {
      const { currentNotification } = useSessionNotifications(activeSessionId);
      useEffect(() => {
        latestCurrent = currentNotification;
      }, [currentNotification]);
      return null;
    }

    const renderTree = (activeSessionId: string) =>
      createElement(
        AppRouterContext.Provider,
        { value: router },
        createElement(
          I18nContext.Provider,
          { value: i18n },
          createElement(Harness, { activeSessionId }),
        ),
      );

    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(renderTree('other'));
    });
    try {
      enqueueNotification(s1Current);
      enqueueNotification(s1Queued);
      enqueueNotification(s2Queued);
      enqueueNotification(s1Last);
      enqueueNotification(s3Queued);

      await act(async () => {
        root.update(renderTree('s1'));
      });

      assert.deepEqual(getCurrent(), s2Queued);
      assert.deepEqual(latestCurrent, s2Queued);
      assert.equal(getQueueSize(), 1);
      assert.deepEqual(dequeueCurrent(), s3Queued);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('removes only the target session notifications on handleNavigate when another session is current', async () => {
    const s2Current = makeItem('perm-s2', 's2', 'permission');
    const s1Queued1 = makeItem('q-s1', 's1', 'question');
    const s3Queued = makeItem('perm-s3', 's3', 'permission');
    const s1Queued2 = makeItem('completed-s1', 's1', 'completed');
    let latestCurrent: NotificationItem | null = null;
    let navigate!: (sessionId: string) => void;
    const readSessions: string[] = [];
    const onSessionRead = (sessionId: string) => {
      readSessions.push(sessionId);
    };

    function Harness() {
      const { currentNotification, handleNavigate } = useSessionNotifications('other', onSessionRead);
      useEffect(() => {
        navigate = handleNavigate;
        latestCurrent = currentNotification;
      }, [handleNavigate, currentNotification]);
      return null;
    }

    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(
        createElement(
          AppRouterContext.Provider,
          { value: router },
          createElement(I18nContext.Provider, { value: i18n }, createElement(Harness)),
        ),
      );
    });
    try {
      enqueueNotification(s2Current);
      enqueueNotification(s1Queued1);
      enqueueNotification(s3Queued);
      enqueueNotification(s1Queued2);

      await act(async () => {
        navigate('s1');
      });

      assert.deepEqual(getCurrent(), s2Current);
      assert.deepEqual(latestCurrent, s2Current);
      assert.equal(getQueueSize(), 1);
      assert.deepEqual(dequeueCurrent(), s3Queued);
      assert.deepEqual(readSessions, ['s1']);
      assert.deepEqual(pushedPaths, ['/chat/s1']);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('clears current and all queued notifications for the target session on handleNavigate and advances', async () => {
    const s1Current = makeItem('perm-s1', 's1', 'permission');
    const s1Queued = makeItem('completed-s1', 's1', 'completed');
    const s2Queued = makeItem('q-s2', 's2', 'question');
    let latestCurrent: NotificationItem | null = null;
    let navigate!: (sessionId: string) => void;

    function Harness() {
      const { currentNotification, handleNavigate } = useSessionNotifications('other');
      useEffect(() => {
        navigate = handleNavigate;
        latestCurrent = currentNotification;
      }, [handleNavigate, currentNotification]);
      return null;
    }

    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(
        createElement(
          AppRouterContext.Provider,
          { value: router },
          createElement(I18nContext.Provider, { value: i18n }, createElement(Harness)),
        ),
      );
    });
    try {
      enqueueNotification(s1Current);
      enqueueNotification(s1Queued);
      enqueueNotification(s2Queued);

      await act(async () => {
        navigate('s1');
      });

      assert.deepEqual(getCurrent(), s2Queued);
      assert.deepEqual(latestCurrent, s2Queued);
      assert.equal(getQueueSize(), 0);
      assert.deepEqual(pushedPaths, ['/chat/s1']);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('keeps queue, unread state, and banner visibility when router guard rejects navigation, and succeeds on retry', async () => {
    const s1Current = makeItem('perm-s1', 's1', 'permission');
    const s1Queued = makeItem('completed-s1', 's1', 'completed');
    const s2Queued = makeItem('q-s2', 's2', 'question');
    let allowNavigation = false;
    const guardCalls: string[] = [];
    const readSessions: string[] = [];
    const nextPushes: string[] = [];
    const guardedRouter = createWorkspaceRouter({
      nextRouter: {
        push: (href) => { nextPushes.push(href); },
        replace: noop,
        back: noop,
        forward: noop,
        refresh: noop,
        prefetch: noop,
      },
      confirmNavigation: () => {
        guardCalls.push(allowNavigation ? 'allow' : 'reject');
        return allowNavigation;
      },
      currentUrl: () => 'http://localhost:3000/chat/other',
    });
    const onSessionRead = (sessionId: string) => {
      readSessions.push(sessionId);
    };

    function Harness() {
      const { currentNotification, handleNavigate } = useSessionNotifications('other', onSessionRead);
      return createElement(SessionNotification, {
        notification: currentNotification ?? s1Current,
        onNavigate: handleNavigate,
        onDismissed: noop,
      });
    }

    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(
        createElement(
          AppRouterContext.Provider,
          { value: guardedRouter },
          createElement(I18nContext.Provider, { value: i18n }, createElement(Harness)),
        ),
      );
    });
    try {
      enqueueNotification(s1Current);
      enqueueNotification(s1Queued);
      enqueueNotification(s2Queued);

      const getBannerClassName = () => {
        const div = root.root.findByType('div');
        return String(div.props.className);
      };
      const clickNavigate = async () => {
        const button = root.root.findByType('button');
        await act(async () => {
          button.props.onClick();
        });
      };

      assert.match(getBannerClassName(), /translate-y-0 opacity-100/);

      // Rejected by guard: keep all S1 notifications, unread state, and visible banner
      await clickNavigate();
      assert.deepEqual(guardCalls, ['reject']);
      assert.deepEqual(nextPushes, []);
      assert.deepEqual(readSessions, []);
      assert.deepEqual(getCurrent(), s1Current);
      assert.equal(getQueueSize(), 2);
      assert.match(getBannerClassName(), /translate-y-0 opacity-100/);

      // Retry after guard allows: navigate, clear S1 notifications, advance to S2, mark read
      allowNavigation = true;
      await clickNavigate();
      assert.deepEqual(guardCalls, ['reject', 'allow']);
      assert.deepEqual(nextPushes, ['/chat/s1']);
      assert.deepEqual(readSessions, ['s1']);
      assert.deepEqual(getCurrent(), s2Queued);
      assert.equal(getQueueSize(), 0);
      assert.ok(JSON.stringify(root.toJSON()).includes('Summary q-s2'));
    } finally {
      await act(async () => root.unmount());
    }
  });
});
