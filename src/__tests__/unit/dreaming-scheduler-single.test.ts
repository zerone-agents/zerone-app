import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import type { QueryResult } from '@zerone-agent/open-agent-sdk';

/* eslint-disable @typescript-eslint/no-require-imports */
const { DreamScheduler } = require('../../lib/dreaming/dream-scheduler') as typeof import('../../lib/dreaming/dream-scheduler');

function createMockProvider() {
  return {
    add: mock.fn(() => Promise.resolve({ ok: true, message: 'added' })),
    replace: mock.fn(() => Promise.resolve({ ok: true, message: 'replaced' })),
    remove: mock.fn(() => Promise.resolve({ ok: true, message: 'removed' })),
    getAll: mock.fn(() => Promise.resolve([])),
    getStats: mock.fn(() => Promise.resolve({ used: 0, limit: 22000, percentage: 0 })),
    getAgentWorkspaceEntries: mock.fn(() => Promise.resolve([])),
    renderSnapshot: mock.fn(() => Promise.resolve('<memories></memories>')),
    search: mock.fn(() => Promise.resolve([])),
    listSessions: mock.fn(() => Promise.resolve([])),
    getMessages: mock.fn(() => Promise.resolve([])),
  };
}

function emptyQueryResult(): QueryResult {
  return {
    text: 'no changes',
    usage: { input_tokens: 0, output_tokens: 0 },
    num_turns: 1,
    duration_ms: 0,
    messages: [],
  };
}

describe('DreamScheduler (single-instance global)', () => {
  const memoriesDir = path.join(os.homedir(), '.yione', 'memories');

  before(() => {
    fs.mkdirSync(memoriesDir, { recursive: true });
  });

  after(() => {
    try {
      const dreamingDir = path.join(memoriesDir, 'dreaming');
      if (fs.existsSync(dreamingDir)) {
        for (const f of fs.readdirSync(dreamingDir)) {
          try { fs.unlinkSync(path.join(dreamingDir, f)); } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  });

  it('runs exactly once even when multiple agent_configs exist', async () => {
    fs.writeFileSync(path.join(memoriesDir, 'MEMORY.md'), '- a fact', 'utf-8');

    const beforeFiles = fs.readdirSync(memoriesDir);
    if (!beforeFiles.includes('MEMORY.md')) {
      throw new Error(`MEMORY.md not present at ${memoriesDir}; files: ${beforeFiles.join(',')}`);
    }

    const callAgent = mock.fn(() => Promise.resolve(emptyQueryResult()));
    const onComplete = mock.fn(() => {});
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoryProvider: createMockProvider() as never,
      callAgent,
      getRecentMessages: () => Promise.resolve([]),
      getAgentConfigs: () => Promise.resolve([
        { id: 'a', name: 'A', systemPrompt: '', enabled: true },
        { id: 'b', name: 'B', systemPrompt: '', enabled: true },
        { id: 'c', name: 'C', systemPrompt: '', enabled: true },
      ]),
      onComplete,
    });

    await scheduler.runAll();

    const callCount = (callAgent.mock as { callCount: () => number }).callCount();
    const onCompleteCount = (onComplete.mock as { callCount: () => number }).callCount();
    if (callCount !== 1) {
      throw new Error(`Expected callCount=1, got ${callCount}. onCompleteCount=${onCompleteCount}. memoriesDir=${memoriesDir}, hasMemory=${fs.existsSync(path.join(memoriesDir, 'MEMORY.md'))}`);
    }

    assert.equal(onCompleteCount, 1);

    scheduler.stop();
  });

  it('skips when global memory files do not exist', async () => {
    try {
      fs.unlinkSync(path.join(memoriesDir, 'MEMORY.md'));
    } catch { /* ignore */ }
    try {
      fs.unlinkSync(path.join(memoriesDir, 'USER.md'));
    } catch { /* ignore */ }

    const callAgent = mock.fn(() => Promise.resolve(emptyQueryResult()));
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoryProvider: createMockProvider() as never,
      callAgent,
      getRecentMessages: () => Promise.resolve([]),
      getAgentConfigs: () => Promise.resolve([]),
    });

    await scheduler.runAll();
    assert.equal(callAgent.mock.callCount(), 0);

    scheduler.stop();
  });
});
