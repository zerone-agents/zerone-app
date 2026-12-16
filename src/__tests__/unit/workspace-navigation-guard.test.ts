import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installWorkspaceNavigationGuard } from '../../lib/workspace-navigation/history-guard';
import {
  HISTORY_GENERATION_KEY,
  HISTORY_INDEX_KEY,
} from '../../lib/workspace-navigation/traversal-tracker';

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
  snapshot() {
    return this.entries.map(entry => ({ state: entry.state, url: entry.url }));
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

test('history guard stamps pushes and replaces without re-confirming router commits', () => {
  const fixture = installWindow();
  let confirmCalls = 0;
  const uninstall = installWorkspaceNavigationGuard(() => { confirmCalls += 1; return false; });
  try {
    fixture.history.pushState({ __NA: true }, '', '/chat/two');
    assert.equal(fixture.target.location.href, 'http://localhost/chat/two');
    assert.equal((fixture.history.state as Record<string, unknown>)[HISTORY_INDEX_KEY], 1);
    assert.equal((fixture.history.state as Record<string, unknown>)[HISTORY_GENERATION_KEY], 0);

    fixture.history.replaceState({ __NA: true }, '', '/chat/two?tab=files');
    assert.equal(fixture.target.location.href, 'http://localhost/chat/two?tab=files');
    assert.equal((fixture.history.state as Record<string, unknown>)[HISTORY_INDEX_KEY], 1);
    assert.equal(confirmCalls, 0, 'HistoryUpdater must never be the confirmation boundary');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('history guard cancels Navigation API traversal without throwing', () => {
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

test('pre-guard Forward is reversed without the Navigation API and entries stay intact', async () => {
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
    assert.deepEqual(fixture.history.snapshot().map(entry => entry.url), [
      'http://localhost/chat/one',
      'http://localhost/chat/two',
      'http://localhost/chat/three',
    ]);
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('directionless pre-guard traversal is allowed without rewriting any history entry', () => {
  const fixture = installWindow([
    { state: { __NA: true }, url: 'http://localhost/chat/one' },
    { state: { __NA: true }, url: 'http://localhost/chat/two' },
    { state: { __NA: true }, url: 'http://localhost/chat/three' },
  ], 1);
  let confirmCalls = 0;
  const uninstall = installWorkspaceNavigationGuard(() => { confirmCalls += 1; return false; });
  try {
    const before = fixture.history.snapshot();
    fixture.history.dispatchPopStateTo(2);
    assert.equal(fixture.target.location.href, 'http://localhost/chat/three');
    assert.deepEqual(fixture.history.snapshot(), before);
    assert.equal(confirmCalls, 0, 'do not prompt when rejection cannot be honored safely');
  } finally {
    uninstall();
    fixture.restore();
  }
});

test('HMR reinstall disposes the prior generation and restores original descriptors', () => {
  const fixture = installWindow();
  const originalDescriptor = Object.getOwnPropertyDescriptor(fixture.history, 'pushState');
  const disposeFirst = installWorkspaceNavigationGuard(() => true);
  const firstWrapper = fixture.history.pushState;
  const disposeSecond = installWorkspaceNavigationGuard(() => true);
  const secondWrapper = fixture.history.pushState;

  assert.notEqual(firstWrapper, secondWrapper);
  disposeFirst();
  assert.equal(fixture.history.pushState, secondWrapper, 'stale cleanup must not remove the new generation');
  fixture.history.pushState({}, '', '/chat/two');
  assert.equal(fixture.target.location.href, 'http://localhost/chat/two');

  disposeSecond();
  assert.deepEqual(Object.getOwnPropertyDescriptor(fixture.history, 'pushState'), originalDescriptor);
  assert.equal(fixture.history.pushState, FakeHistory.prototype.pushState);
  fixture.restore();
});

test('history guard warns before unload only when discard is rejected', () => {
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
