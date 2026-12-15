import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approveNextWorkspaceNavigation, installWorkspaceNavigationGuard } from '../../hooks/useWorkspaceNavigationGuard';

class FakeHistory {
  state: unknown = null;
  url: string;
  private entries: Array<{ state: unknown; url: string }>;
  private index: number;

  constructor(
    entries: Array<{ state: unknown; url: string }> = [
      { state: { __NA: true }, url: 'http://localhost/chat/one' },
    ],
    initialIndex = entries.length - 1,
  ) {
    this.entries = entries;
    this.index = initialIndex;
    this.state = entries[this.index].state;
    this.url = entries[this.index].url;
  }

  get length() { return this.entries.length; }
  pushState(data: unknown, _unused: unknown, url?: string | URL | null) {
    this.entries.splice(this.index + 1);
    this.entries.push({ state: data, url: new URL(url ?? this.url, this.url).href });
    this.index++;
    this.state = data;
    this.url = this.entries[this.index].url;
  }
  replaceState(data: unknown, _unused: unknown, url?: string | URL | null) {
    this.entries[this.index] = { state: data, url: new URL(url ?? this.url, this.url).href };
    this.state = data;
    this.url = this.entries[this.index].url;
  }
  go(delta: number) {
    queueMicrotask(() => {
      this.index = Math.max(0, Math.min(this.entries.length - 1, this.index + delta));
      this.state = this.entries[this.index].state;
      this.url = this.entries[this.index].url;
      const event = new Event('popstate', { cancelable: true });
      Object.defineProperty(event, 'state', { value: this.state });
      window.dispatchEvent(event);
    });
  }
  back() { this.go(-1); }
  forward() { this.go(1); }
  dispatchPopStateTo(index: number) {
    this.index = index;
    this.state = this.entries[index].state;
    this.url = this.entries[index].url;
    const event = new Event('popstate', { cancelable: true });
    Object.defineProperty(event, 'state', { value: this.state });
    window.dispatchEvent(event);
  }
}

function installWindow(
  entries?: Array<{ state: unknown; url: string }>,
  initialIndex?: number,
) {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const target = new EventTarget() as EventTarget & {
    location: { href: string };
    history: FakeHistory;
    navigation?: unknown;
    next?: unknown;
  };
  const history = new FakeHistory(entries, initialIndex);
  target.location = { get href() { return history.url; } };
  target.history = history;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: target });
  return {
    target,
    history,
    restore() {
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    },
  };
}

test('central navigation guard rejects history pushes before the URL changes without throwing', () => {
  const fixture = installWindow();
  let allowed = false;
  const uninstall = installWorkspaceNavigationGuard(() => allowed);
  try {
    assert.doesNotThrow(() => fixture.history.pushState({}, '', '/chat/two'));
    assert.equal(fixture.target.location.href, 'http://localhost/chat/one');
    allowed = true;
    fixture.history.pushState({}, '', '/chat/two');
    assert.equal(fixture.target.location.href, 'http://localhost/chat/two');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('central navigation guard confirms traversal to history entries created before installation', async () => {
  const fixture = installWindow([
    { state: { __NA: true }, url: 'http://localhost/chat/zero' },
    { state: { __NA: true }, url: 'http://localhost/chat/one' },
  ]);
  const allowed = false;
  const uninstall = installWorkspaceNavigationGuard(() => allowed);
  try {
    fixture.history.back();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(fixture.target.location.href, 'http://localhost/chat/one');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('central navigation guard cancels Navigation API traversal without throwing', () => {
  const fixture = installWindow();
  const navigation = new EventTarget() as EventTarget & { currentEntry: { index: number } | null };
  navigation.currentEntry = { index: 1 };
  fixture.target.navigation = navigation;
  const allowed = false;
  const uninstall = installWorkspaceNavigationGuard(() => allowed);
  try {
    const event = new Event('navigate', { cancelable: true });
    Object.defineProperties(event, {
      navigationType: { value: 'traverse' },
      canIntercept: { value: true },
      destination: { value: { index: 0 } },
    });
    navigation.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('central navigation guard cancels popstate before later listeners run', async () => {
  const fixture = installWindow();
  let allowed = true;
  const uninstall = installWorkspaceNavigationGuard(() => allowed);
  const laterListenerIndexes: number[] = [];
  fixture.target.addEventListener('popstate', event => {
    laterListenerIndexes.push((event as PopStateEvent).state?.__zeroneWorkspaceHistoryIndex);
  });
  try {
    fixture.history.pushState({}, '', '/chat/two');
    allowed = false;
    fixture.history.back();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(fixture.target.location.href, 'http://localhost/chat/two');
    assert.deepEqual(laterListenerIndexes, [1]);
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('Next Router push is rejected before the router commits and approval is consumed once', () => {
  const fixture = installWindow();
  let routerCalls = 0;
  let confirmCalls = 0;
  let allowed = false;
  const router = {
    push(_href: string) {
      routerCalls += 1;
      fixture.history.pushState({}, '', _href);
    },
    replace(_href: string) {
      routerCalls += 1;
      fixture.history.replaceState({}, '', _href);
    },
  };
  fixture.target.next = { router };
  const uninstall = installWorkspaceNavigationGuard(() => {
    confirmCalls += 1;
    return allowed;
  });
  try {
    router.push('/settings');
    assert.equal(routerCalls, 0);
    assert.equal(confirmCalls, 1);
    assert.equal(fixture.target.location.href, 'http://localhost/chat/one');

    allowed = true;
    router.push('/settings');
    assert.equal(routerCalls, 1);
    assert.equal(confirmCalls, 2, 'HistoryUpdater must consume the approval without confirming twice');
    assert.equal(fixture.target.location.href, 'http://localhost/settings');

    allowed = false;
    router.replace('/chat/other');
    assert.equal(routerCalls, 1);
    assert.equal(confirmCalls, 3);
    assert.equal(fixture.target.location.href, 'http://localhost/settings');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('caller-confirmed router navigation consumes a one-shot preapproval', () => {
  const fixture = installWindow();
  let routerCalls = 0;
  let confirmCalls = 0;
  let allowed = false;
  const router = {
    push(href: string) {
      routerCalls += 1;
      fixture.history.pushState({}, '', href);
    },
    replace(href: string) {
      routerCalls += 1;
      fixture.history.replaceState({}, '', href);
    },
  };
  fixture.target.next = { router };
  const confirm = () => {
    confirmCalls += 1;
    return allowed;
  };
  const uninstall = installWorkspaceNavigationGuard(confirm);
  try {
    allowed = true;
    assert.equal(confirm(), true);
    approveNextWorkspaceNavigation();
    allowed = false;

    router.push('/settings');
    assert.equal(routerCalls, 1);
    assert.equal(confirmCalls, 1, 'guarded router must not prompt again after caller confirmation');
    assert.equal(fixture.target.location.href, 'http://localhost/settings');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('Navigation API traversal confirmation is not repeated by popstate', () => {
  const fixture = installWindow([
    { state: { __NA: true }, url: 'http://localhost/chat/zero' },
    { state: { __NA: true }, url: 'http://localhost/chat/one' },
  ], 1);
  const navigation = new EventTarget() as EventTarget & { currentEntry: { index: number } | null };
  navigation.currentEntry = { index: 1 };
  fixture.target.navigation = navigation;
  let confirmCalls = 0;
  const uninstall = installWorkspaceNavigationGuard(() => {
    confirmCalls += 1;
    return true;
  });
  try {
    const event = new Event('navigate', { cancelable: true });
    Object.defineProperties(event, {
      navigationType: { value: 'traverse' },
      canIntercept: { value: true },
      destination: { value: { index: 0, url: 'http://localhost/chat/zero' } },
    });
    navigation.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    assert.equal(confirmCalls, 1);

    navigation.currentEntry = { index: 0 };
    fixture.history.dispatchPopStateTo(0);
    assert.equal(confirmCalls, 1, 'popstate must reuse the Navigation API approval');
    assert.equal(fixture.target.location.href, 'http://localhost/chat/zero');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('pre-guard Forward is reversed without the Navigation API', async () => {
  const fixture = installWindow([
    { state: { __NA: true }, url: 'http://localhost/chat/one' },
    { state: { __NA: true }, url: 'http://localhost/chat/two' },
    { state: { __NA: true }, url: 'http://localhost/chat/three' },
  ], 1);
  const allowed = false;
  const uninstall = installWorkspaceNavigationGuard(() => allowed);
  try {
    fixture.history.forward();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(fixture.target.location.href, 'http://localhost/chat/two');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('pre-guard browser traversal without a direction hint restores the known entry in place', () => {
  const fixture = installWindow([
    { state: { __NA: true }, url: 'http://localhost/chat/one' },
    { state: { __NA: true }, url: 'http://localhost/chat/two' },
    { state: { __NA: true }, url: 'http://localhost/chat/three' },
  ], 1);
  const allowed = false;
  const uninstall = installWorkspaceNavigationGuard(() => allowed);
  try {
    fixture.history.dispatchPopStateTo(2);
    assert.equal(fixture.target.location.href, 'http://localhost/chat/two');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('central navigation guard warns before unload only when discard is rejected', () => {
  const fixture = installWindow();
  let allowed = false;
  const uninstall = installWorkspaceNavigationGuard(() => allowed);
  try {
    const blocked = new Event('beforeunload', { cancelable: true });
    fixture.target.dispatchEvent(blocked);
    assert.equal(blocked.defaultPrevented, true);
    allowed = true;
    const clear = new Event('beforeunload', { cancelable: true });
    fixture.target.dispatchEvent(clear);
    assert.equal(clear.defaultPrevented, false);
  } finally {
    uninstall();
    fixture.restore();
  }
});
