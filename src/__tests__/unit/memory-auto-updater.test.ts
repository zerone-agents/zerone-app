import { describe, it, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryAutoUpdater } from '../../lib/memory/auto-updater';
import type { AutoUpdaterConfig } from '../../lib/memory/auto-updater';

function createMockProvider() {
  return {
    add: mock.fn(() => Promise.resolve({ ok: true, message: 'added' })),
    replace: mock.fn(() => Promise.resolve({ ok: true, message: 'replaced' })),
    remove: mock.fn(() => Promise.resolve({ ok: true, message: 'removed' })),
    getAll: mock.fn(() => Promise.resolve([])),
    getStats: mock.fn(() => Promise.resolve({ used: 0, limit: 2200, percentage: 0 })),
    renderSnapshot: mock.fn(() => Promise.resolve('<memories>mock snapshot</memories>')),
    promoteToLongTerm: mock.fn(() => Promise.resolve({ ok: true, message: 'promoted' })),
    search: mock.fn(() => Promise.resolve([])),
    listSessions: mock.fn(() => Promise.resolve([])),
    getMessages: mock.fn(() => Promise.resolve([])),
  };
}

function createConfig(overrides?: Partial<AutoUpdaterConfig>): AutoUpdaterConfig {
  const provider = createMockProvider();
  return {
    interval: 3,
    memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
    callModel: mock.fn(() => Promise.resolve(JSON.stringify({ operations: [], reasoning: 'no changes' }))),
    getRecentMessages: mock.fn(() => Promise.resolve([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' },
    ])),
    ...overrides,
  };
}

describe('MemoryAutoUpdater', () => {
  let logs: string[];
  const originalLog = console.log;
  const originalWarn = console.warn;

  beforeEach(() => {
    logs = [];
    console.log = (...args: unknown[]) => {
      logs.push(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
    };
    console.warn = (...args: unknown[]) => {
      logs.push('WARN:' + args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
    };
  });

  afterEach(() => {
    console.log = originalLog;
    console.warn = originalWarn;
  });

  it('onUserMessage increments counter', () => {
    const config = createConfig();
    const updater = new MemoryAutoUpdater(config);

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-1');
    updater.onUserMessage('session-1');

    const counterLog = logs.filter(l => l.includes('onUserMessage'));
    assert.equal(counterLog.length, 3);
    assert.ok(counterLog[0].includes('"counter":1'), `got: ${counterLog[0]}`);
    assert.ok(counterLog[1].includes('"counter":2'), `got: ${counterLog[1]}`);
    assert.ok(counterLog[2].includes('"counter":3'), `got: ${counterLog[2]}`);
  });

  it('checkAndUpdate skips when counter below interval', async () => {
    const config = createConfig({ interval: 5 });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-1');

    await updater.checkAndUpdate('session-1', 'main', emitStatus);

    assert.equal(emitStatus.mock.callCount(), 0);
    assert.ok(logs.some(l => l.includes('check skipped')));
  });

  it('checkAndUpdate triggers when counter reaches interval', async () => {
    const config = createConfig({ interval: 2 });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-1');

    await updater.checkAndUpdate('session-1', 'main', emitStatus);

    assert.equal((config.callModel as unknown as { mock: { callCount: () => number } }).mock.callCount(), 1);
    assert.ok(logs.some(l => l.includes('triggering analysis')));
    assert.ok(logs.some(l => l.includes('update complete')));
  });

  it('checkAndUpdate resets counter after trigger', async () => {
    const config = createConfig({ interval: 2 });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', emitStatus);

    // Next call should skip (counter reset to 0)
    logs.length = 0;
    await updater.checkAndUpdate('session-1', 'main', emitStatus);
    assert.ok(logs.some(l => l.includes('check skipped')));
  });

  it('checkAndUpdate executes add operations', async () => {
    const provider = createMockProvider();
    const config = createConfig({
      interval: 1,
      memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
      callModel: mock.fn(() => Promise.resolve(JSON.stringify({
        operations: [{ action: 'add', target: 'memory', content: 'new fact' }],
        reasoning: 'learned something new',
      }))),
    });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', emitStatus);

    assert.equal(provider.add.mock.callCount(), 1);
    const call = provider.add.mock.calls[0];
    assert.deepEqual(call.arguments, ['main', 'memory', 'new fact']);
    assert.equal(emitStatus.mock.callCount(), 1);
  });

  it('checkAndUpdate executes replace operations', async () => {
    const provider = createMockProvider();
    const config = createConfig({
      interval: 1,
      memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
      callModel: mock.fn(() => Promise.resolve(JSON.stringify({
        operations: [{ action: 'replace', target: 'user', old_text: 'old', new_text: 'new' }],
        reasoning: 'updated preference',
      }))),
    });
    const updater = new MemoryAutoUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', mock.fn());

    assert.equal(provider.replace.mock.callCount(), 1);
    const call = provider.replace.mock.calls[0];
    assert.deepEqual(call.arguments, ['main', 'user', 'old', 'new']);
  });

  it('checkAndUpdate executes remove operations', async () => {
    const provider = createMockProvider();
    const config = createConfig({
      interval: 1,
      memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
      callModel: mock.fn(() => Promise.resolve(JSON.stringify({
        operations: [{ action: 'remove', target: 'memory', text: 'stale info' }],
        reasoning: 'removed outdated',
      }))),
    });
    const updater = new MemoryAutoUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', mock.fn());

    assert.equal(provider.remove.mock.callCount(), 1);
    const call = provider.remove.mock.calls[0];
    assert.deepEqual(call.arguments, ['main', 'memory', 'stale info']);
  });

  it('checkAndUpdate handles model failure gracefully', async () => {
    const config = createConfig({
      interval: 1,
      callModel: mock.fn(() => Promise.reject(new Error('API timeout'))),
    });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', emitStatus);

    assert.equal(emitStatus.mock.callCount(), 0);
    assert.ok(logs.some(l => l.includes('WARN:') && l.includes('analysis failed')));
  });

  it('checkAndUpdate handles invalid JSON gracefully', async () => {
    const config = createConfig({
      interval: 1,
      callModel: mock.fn(() => Promise.resolve('not json at all')),
    });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', emitStatus);

    assert.equal(emitStatus.mock.callCount(), 0);
    assert.ok(logs.some(l => l.includes('model response')));
  });

  it('checkAndUpdate handles operation failure gracefully', async () => {
    const provider = createMockProvider();
    provider.add.mock.mockImplementation(() => Promise.resolve({ ok: false, message: 'disk full' }));
    const config = createConfig({
      interval: 1,
      memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
      callModel: mock.fn(() => Promise.resolve(JSON.stringify({
        operations: [{ action: 'add', target: 'memory', content: 'test' }],
        reasoning: 'test',
      }))),
    });
    const updater = new MemoryAutoUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', mock.fn());

    assert.ok(logs.some(l => l.includes('operation executed') && l.includes('"ok":false')), `logs: ${logs.join('\n')}`);
    assert.ok(logs.some(l => l.includes('update complete') && l.includes('"failed":1')), `logs: ${logs.join('\n')}`);
  });

  it('sessions are isolated', async () => {
    const config = createConfig({ interval: 2 });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-2');

    await updater.checkAndUpdate('session-1', 'main', emitStatus);
    assert.equal((config.callModel as unknown as { mock: { callCount: () => number } }).mock.callCount(), 0);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', emitStatus);
    assert.equal((config.callModel as unknown as { mock: { callCount: () => number } }).mock.callCount(), 1);
  });

  it('emits status notification when operations succeed', async () => {
    const config = createConfig({
      interval: 1,
      callModel: mock.fn(() => Promise.resolve(JSON.stringify({
        operations: [{ action: 'add', target: 'memory', content: 'fact' }],
        reasoning: 'learned something',
      }))),
    });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', emitStatus);

    assert.equal(emitStatus.mock.callCount(), 1);
    const emitted = JSON.parse(emitStatus.mock.calls[0].arguments[0].data);
    assert.equal(emitted.notification, true);
    assert.equal(emitted.title, 'Memory Updated');
    assert.equal(emitted.message, 'learned something');
  });

  it('does not emit status when no operations succeed', async () => {
    const provider = createMockProvider();
    provider.add.mock.mockImplementation(() => Promise.resolve({ ok: false, message: 'dup' }));
    const config = createConfig({
      interval: 1,
      memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
      callModel: mock.fn(() => Promise.resolve(JSON.stringify({
        operations: [{ action: 'add', target: 'memory', content: 'dup' }],
        reasoning: 'test',
      }))),
    });
    const updater = new MemoryAutoUpdater(config);
    const emitStatus = mock.fn();

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main', emitStatus);

    assert.equal(emitStatus.mock.callCount(), 0);
  });

  it('checkAndUpdate passes dynamic agentName to renderSnapshot', async () => {
    const provider = createMockProvider();
    const config = createConfig({
      interval: 1,
      memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
      callModel: mock.fn(() => Promise.resolve(JSON.stringify({
        operations: [{ action: 'add', target: 'memory', content: 'fact' }],
        reasoning: 'test',
      }))),
    });
    const updater = new MemoryAutoUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'custom-agent', mock.fn());

    const snapshotCalls = (provider.renderSnapshot as unknown as { mock: { calls: Array<{ arguments: string[] }> } }).mock.calls;
    assert.equal(snapshotCalls[0].arguments[0], 'custom-agent');
  });

  it('checkAndUpdate passes dynamic agentName to executeOperation', async () => {
    const provider = createMockProvider();
    const config = createConfig({
      interval: 1,
      memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
      callModel: mock.fn(() => Promise.resolve(JSON.stringify({
        operations: [{ action: 'add', target: 'memory', content: 'fact' }],
        reasoning: 'test',
      }))),
    });
    const updater = new MemoryAutoUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'custom-agent', mock.fn());

    const addCalls = (provider.add as unknown as { mock: { calls: Array<{ arguments: string[] }> } }).mock.calls;
    assert.equal(addCalls[0].arguments[0], 'custom-agent');
  });
});
