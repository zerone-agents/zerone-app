import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installWorkspaceNavigationGuard } from '../../hooks/useWorkspaceNavigationGuard';

class FakeHistory {
  state: unknown = null;
  url = 'http://localhost/chat/one';
  private entries: Array<{ state: unknown; url: string }> = [
    { state: { __NA: true }, url: 'http://localhost/chat/one' },
  ];
  private index = 0;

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
}

function installWindow() {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const target = new EventTarget() as EventTarget & {
    location: { href: string };
    history: FakeHistory;
  };
  const history = new FakeHistory();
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

test('central navigation guard rejects history pushes before the URL changes', () => {
  const fixture = installWindow();
  let allowed = false;
  const uninstall = installWorkspaceNavigationGuard(() => allowed);
  try {
    assert.throws(() => fixture.history.pushState({}, '', '/chat/two'), { name: 'AbortError' });
    assert.equal(fixture.target.location.href, 'http://localhost/chat/one');
    allowed = true;
    fixture.history.pushState({}, '', '/chat/two');
    assert.equal(fixture.target.location.href, 'http://localhost/chat/two');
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
