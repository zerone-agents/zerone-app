import { describe, it, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryAutoUpdater } from '../../lib/memory/auto-updater';
import type { AutoUpdaterConfig } from '../../lib/memory/auto-updater';
import type { QueryResult, Message } from '@zerone-agent/open-agent-sdk';

function createMockProvider() {
  return {
    add: mock.fn(() => Promise.resolve({ ok: true, message: 'added' })),
    replace: mock.fn(() => Promise.resolve({ ok: true, message: 'replaced' })),
    remove: mock.fn(() => Promise.resolve({ ok: true, message: 'removed' })),
    getAll: mock.fn(() => Promise.resolve([])),
    getStats: mock.fn(() => Promise.resolve({ used: 0, limit: 22000, percentage: 0 })),
    renderSnapshot: mock.fn(() => Promise.resolve('<memories>mock snapshot</memories>')),
    search: mock.fn(() => Promise.resolve([])),
    listSessions: mock.fn(() => Promise.resolve([])),
    getMessages: mock.fn(() => Promise.resolve([])),
  };
}

function createQueryResult(toolCalls: Array<{ action: string; target: string; content?: string }>): QueryResult {
  const messages: Message[] = [];
  if (toolCalls.length > 0) {
    messages.push({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: toolCalls.map((tc, i) => ({
          type: 'tool_use' as const,
          id: `tool-${i}`,
          name: 'Memory',
          input: tc,
        })),
      },
      uuid: 'msg-1',
      timestamp: new Date().toISOString(),
    });
  }
  return {
    text: toolCalls.length > 0 ? '' : 'no changes needed',
    usage: { input_tokens: 100, output_tokens: 50 },
    num_turns: toolCalls.length > 0 ? 2 : 1,
    duration_ms: 500,
    messages,
  };
}

function createConfig(overrides?: Partial<AutoUpdaterConfig>): AutoUpdaterConfig {
  const provider = createMockProvider();
  return {
    interval: 3,
    memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
    callAgent: mock.fn(() => Promise.resolve(createQueryResult([]))),
    getRecentMessages: mock.fn(() => Promise.resolve([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' },
    ])),
    ...overrides,
  };
}

describe('MemoryAutoUpdater', () => {
  let logs: string[];
  let activeUpdaters: MemoryAutoUpdater[];
  const originalLog = console.log;
  const originalWarn = console.warn;

  function createUpdater(config: AutoUpdaterConfig): MemoryAutoUpdater {
    const updater = new MemoryAutoUpdater(config);
    activeUpdaters.push(updater);
    return updater;
  }

  beforeEach(() => {
    logs = [];
    activeUpdaters = [];
    console.log = (...args: unknown[]) => {
      logs.push(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
    };
    console.warn = (...args: unknown[]) => {
      logs.push('WARN:' + args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
    };
  });

  afterEach(() => {
    for (const u of activeUpdaters) u.destroy();
    console.log = originalLog;
    console.warn = originalWarn;
  });

  it('onUserMessage increments counter', () => {
    const config = createConfig();
    const updater = createUpdater(config);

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
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-1');

    await updater.checkAndUpdate('session-1', 'main');

    assert.equal((config.callAgent as unknown as { mock: { callCount: () => number } }).mock.callCount(), 0);
    assert.ok(logs.some(l => l.includes('check skipped')));
  });

  it('checkAndUpdate triggers when counter reaches interval', async () => {
    const config = createConfig({ interval: 2 });
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-1');

    await updater.checkAndUpdate('session-1', 'main');

    assert.equal((config.callAgent as unknown as { mock: { callCount: () => number } }).mock.callCount(), 1);
    assert.ok(logs.some(l => l.includes('triggering analysis')));
    assert.ok(logs.some(l => l.includes('agent completed')));
  });

  it('checkAndUpdate resets counter after trigger', async () => {
    const config = createConfig({ interval: 2 });
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main');

    logs.length = 0;
    await updater.checkAndUpdate('session-1', 'main');
    assert.ok(logs.some(l => l.includes('check skipped')));
  });

  it('checkAndUpdate passes snapshot and messages to agent', async () => {
    const config = createConfig({ interval: 1 });
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main');

    const callAgentMock = config.callAgent as unknown as { mock: { calls: Array<{ arguments: string[] }> } };
    const call = callAgentMock.mock.calls[0];
    assert.ok(call.arguments[0].includes('记忆管家'), `system prompt should contain role, got: ${call.arguments[0]}`);
    assert.ok(call.arguments[1].includes('mock snapshot'), `user prompt should contain snapshot, got: ${call.arguments[1]}`);
  });

  it('checkAndUpdate handles agent failure gracefully', async () => {
    const config = createConfig({
      interval: 1,
      callAgent: mock.fn(() => Promise.resolve(null)),
    });
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main');

    assert.ok(logs.some(l => l.includes('agent call failed')));
  });

  it('checkAndUpdate handles agent exception gracefully', async () => {
    const config = createConfig({
      interval: 1,
      callAgent: mock.fn(() => Promise.reject(new Error('API timeout'))),
    });
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main');

    assert.ok(logs.some(l => l.includes('WARN:') && l.includes('analysis failed')));
  });

  it('sessions are isolated', async () => {
    const config = createConfig({ interval: 2 });
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    updater.onUserMessage('session-2');

    await updater.checkAndUpdate('session-1', 'main');
    assert.equal((config.callAgent as unknown as { mock: { callCount: () => number } }).mock.callCount(), 0);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main');
    assert.equal((config.callAgent as unknown as { mock: { callCount: () => number } }).mock.callCount(), 1);
  });

  it('checkAndUpdate passes dynamic agentName to renderSnapshot', async () => {
    const provider = createMockProvider();
    const config = createConfig({
      interval: 1,
      memoryProvider: provider as unknown as AutoUpdaterConfig['memoryProvider'],
    });
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'custom-agent');

    const snapshotCalls = (provider.renderSnapshot as unknown as { mock: { calls: Array<{ arguments: string[] }> } }).mock.calls;
    assert.equal(snapshotCalls[0].arguments[0], 'custom-agent');
  });

  it('logs tool call count from agent result', async () => {
    const config = createConfig({
      interval: 1,
      callAgent: mock.fn(() => Promise.resolve(createQueryResult([
        { action: 'add', target: 'memory', content: 'new fact' },
      ]))),
    });
    const updater = createUpdater(config);

    updater.onUserMessage('session-1');
    await updater.checkAndUpdate('session-1', 'main');

    assert.ok(logs.some(l => l.includes('memory updated')));
    assert.ok(logs.some(l => l.includes('"toolCallCount":1')));
  });
});
