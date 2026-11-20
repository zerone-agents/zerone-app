import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import type { QueryResult } from '@zerone-agent/agent-sdk';
import { deleteSetting, getSetting, setSetting } from '@/lib/db';
import { formatAuditLocalDate } from '../../lib/dreaming/dream-engine';

/* eslint-disable @typescript-eslint/no-require-imports */
const { DreamScheduler } = require('../../lib/dreaming/dream-scheduler') as typeof import('../../lib/dreaming/dream-scheduler');

function createMockProvider() {
  return {
    add: mock.fn(() => Promise.resolve({ ok: true, message: 'added' })),
    replace: mock.fn(() => Promise.resolve({ ok: true, message: 'replaced' })),
    remove: mock.fn(() => Promise.resolve({ ok: true, message: 'removed' })),
    getAll: mock.fn(() => Promise.resolve([])),
    getStats: mock.fn(() => Promise.resolve({ used: 0, limit: 22000, percentage: 0 })),
    getAgentWorkspaceEntries: mock.fn(() => []),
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
  const memoriesDir = path.join(os.tmpdir(), `zerone-test-memories-${Date.now()}`);

  before(() => {
    fs.mkdirSync(memoriesDir, { recursive: true });
  });

  after(() => {
    try {
      fs.rmSync(memoriesDir, { recursive: true, force: true });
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
      memoriesDir,
      memoryProvider: createMockProvider() as never,
      callAgent,
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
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

  it('runs even when global memory files do not exist', async () => {
    try {
      fs.unlinkSync(path.join(memoriesDir, 'MEMORY.md'));
    } catch { /* ignore */ }
    try {
      fs.unlinkSync(path.join(memoriesDir, 'USER.md'));
    } catch { /* ignore */ }

    const callAgent = mock.fn(() => Promise.resolve(emptyQueryResult()));
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoriesDir,
      memoryProvider: createMockProvider() as never,
      callAgent,
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
    });

    await scheduler.runAll();
    assert.equal(callAgent.mock.callCount(), 1);

    scheduler.stop();
  });

  it('does not save last-run when the Agent call fails', async () => {
    const legacyLastRunFile = path.join(memoriesDir, 'failed-last-run.json');
    const auditDir = path.join(memoriesDir, 'failed-dream-audit');
    const onComplete = mock.fn(() => {});
    const onError = mock.fn(() => {});
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoriesDir,
      legacyLastRunFile,
      auditDir,
      memoryProvider: createMockProvider() as never,
      callAgent: () => Promise.resolve(null),
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
      onComplete,
      onError,
    });

    await scheduler.runAll();

    assert.equal(fs.existsSync(legacyLastRunFile), false);
    assert.equal(onComplete.mock.callCount(), 0);
    assert.equal(onError.mock.callCount(), 1);
    const auditFiles = fs.readdirSync(auditDir).filter((file) => file.endsWith('.json'));
    assert.equal(auditFiles.length, 1);
    const audit = JSON.parse(fs.readFileSync(path.join(auditDir, auditFiles[0]), 'utf-8'));
    assert.equal(audit.status, 'failed');
    assert.match(audit.error, /未生成结果/);
    scheduler.stop();
  });

  it('records an Agent timeout without advancing last-run', async () => {
    const auditDir = path.join(memoriesDir, 'timeout-dream-audit');
    const onError = mock.fn(() => {});
    deleteSetting('dream_last_run_at');
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoriesDir,
      auditDir,
      memoryProvider: createMockProvider() as never,
      callAgent: () => Promise.reject(new Error('Agent timed out after 600000ms')),
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
      onError,
    });

    await scheduler.runAll();

    const auditFiles = fs.readdirSync(auditDir).filter((file) => file.endsWith('.json'));
    const audit = JSON.parse(fs.readFileSync(path.join(auditDir, auditFiles[0]), 'utf-8'));
    assert.equal(audit.status, 'timeout');
    assert.match(audit.error, /timed out/);
    assert.equal(getSetting('dream_last_run_at'), undefined);
    assert.equal(onError.mock.callCount(), 1);
    scheduler.stop();
  });

  it('interrupts Dreaming during sleep, records it, and retries the missed run after resume', async () => {
    const auditDir = path.join(memoriesDir, 'sleep-dream-audit');
    deleteSetting('dream_last_run_at');
    let receivedSignal: AbortSignal | undefined;
    let calls = 0;
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoriesDir,
      auditDir,
      memoryProvider: createMockProvider() as never,
      callAgent: (_system, _user, options) => {
        calls++;
        receivedSignal = options?.abortSignal;
        if (calls === 1) {
          return new Promise((_, reject) => {
            receivedSignal?.addEventListener('abort', () => reject(receivedSignal?.reason), { once: true });
          });
        }
        return Promise.resolve(emptyQueryResult());
      },
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
    });

    const run = scheduler.runAll();
    await new Promise((resolve) => setImmediate(resolve));
    await scheduler.suspendForSystemSleep();
    await run;

    const auditFiles = fs.readdirSync(auditDir).filter((file) => file.endsWith('.json'));
    const interruptedAudit = JSON.parse(fs.readFileSync(path.join(auditDir, auditFiles[0]), 'utf-8'));
    assert.equal(interruptedAudit.status, 'sleep-interrupted');
    assert.equal(getSetting('dream_last_run_at'), undefined);

    const now = new Date();
    now.setHours(4, 0, 0, 0);
    const originalNow = Date.now;
    Date.now = () => now.getTime();
    try {
      await scheduler.resumeFromSystemSleep();
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      Date.now = originalNow;
    }
    assert.equal(calls, 2);
    scheduler.stop();
  });

  it('does not mark an empty Agent response as a successful Dreaming run', async () => {
    const legacyLastRunFile = path.join(memoriesDir, 'empty-result-last-run.json');
    deleteSetting('dream_last_run_at');
    const onComplete = mock.fn(() => {});
    const onError = mock.fn(() => {});
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoriesDir,
      legacyLastRunFile,
      memoryProvider: createMockProvider() as never,
      callAgent: () => Promise.resolve({ ...emptyQueryResult(), text: '' }),
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
      onComplete,
      onError,
    });

    await scheduler.runAll();

    assert.equal(onComplete.mock.callCount(), 0);
    assert.equal(onError.mock.callCount(), 1);
    assert.equal(getSetting('dream_last_run_at'), undefined);
    assert.equal(fs.existsSync(legacyLastRunFile), false);
    scheduler.stop();
  });

  it('uses the local calendar date for Dreaming audit filenames', () => {
    const timestamp = '2026-07-24T21:25:59.248Z';
    const date = new Date(timestamp);
    const expected = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

    assert.equal(formatAuditLocalDate(timestamp), expected);
  });

  it('migrates the legacy last-run file into SQLite and removes the file', () => {
    const legacyLastRunFile = path.join(memoriesDir, 'legacy-last-run.json');
    const timestamp = Date.UTC(2026, 6, 25, 3, 0, 0);
    deleteSetting('dream_last_run_at');
    fs.writeFileSync(legacyLastRunFile, JSON.stringify({ timestamp }), 'utf-8');
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoriesDir,
      legacyLastRunFile,
      memoryProvider: createMockProvider() as never,
      callAgent: () => Promise.resolve(emptyQueryResult()),
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
    });

    const internals = scheduler as unknown as { loadLastRun(): number | null };
    assert.equal(internals.loadLastRun(), timestamp);
    assert.equal(getSetting('dream_last_run_at'), String(timestamp));
    assert.equal(fs.existsSync(legacyLastRunFile), false);
    scheduler.stop();
  });

  it('starts a six-hour health check and compensates a missed 3am run', () => {
    const now = new Date(2026, 6, 28, 12, 0, 0);
    const latestScheduledRun = new Date(2026, 6, 28, 3, 0, 0);
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoriesDir,
      legacyLastRunFile: path.join(memoriesDir, 'health-check-last-run.json'),
      memoryProvider: createMockProvider() as never,
      callAgent: () => Promise.resolve(emptyQueryResult()),
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
    });
    const internals = scheduler as unknown as {
      healthCheckTimer: NodeJS.Timeout | null;
      shouldCompensateLatestMissedRun(now: Date): boolean;
    };

    setSetting('dream_last_run_at', String(latestScheduledRun.getTime()));
    assert.equal(internals.shouldCompensateLatestMissedRun(now), false);

    setSetting('dream_last_run_at', String(latestScheduledRun.getTime() - 1));
    assert.equal(internals.shouldCompensateLatestMissedRun(now), true);

    setSetting('dream_last_run_at', String(Date.now()));
    scheduler.start();
    assert.notEqual(internals.healthCheckTimer, null);
    scheduler.stop();
    assert.equal(internals.healthCheckTimer, null);
    deleteSetting('dream_last_run_at');
  });

  it('reports each workspace with its own capacity and path', async () => {
    const provider = {
      ...createMockProvider(),
      getAgentWorkspaceEntries: mock.fn(() => [
        {
          workDir: '/projects/a',
          entries: [{
            id: 'memory-a',
            target: 'workspace' as const,
            agentName: 'global',
            content: '中'.repeat(4000),
            revision: 1,
            createdAt: '',
            updatedAt: '2026-08-01 12:00:00',
          }],
        },
        {
          workDir: '/projects/b',
          entries: [{
            id: 'memory-b',
            target: 'workspace' as const,
            agentName: 'global',
            content: 'B'.repeat(200),
            revision: 1,
            createdAt: '',
            updatedAt: '2026-09-02 12:00:00',
          }],
        },
      ]),
    };
    const capturedUserPrompts: string[] = [];
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *',
      memoriesDir,
      legacyLastRunFile: path.join(memoriesDir, 'workspace-last-run.json'),
      memoryProvider: provider as never,
      callAgent: (_systemPrompt, userPrompt) => {
        capturedUserPrompts.push(userPrompt);
        return Promise.resolve(emptyQueryResult());
      },
      systemPrompt: '',
      getRecentMessages: () => Promise.resolve([]),
    });

    await scheduler.runAll();

    assert.equal(capturedUserPrompts.length, 3);
    const capturedUserPrompt = capturedUserPrompts.join('\n');
    assert.match(capturedUserPrompt, /工作区记忆 \/projects\/a：80% 已用（8000\/10000 加权字符）/);
    assert.match(capturedUserPrompt, /工作区记忆 \/projects\/b：2% 已用（200\/10000 加权字符）/);
    assert.match(capturedUserPrompts[0]!, /### \/projects\/a/);
    assert.doesNotMatch(capturedUserPrompts[0]!, /### \/projects\/b/);
    assert.match(capturedUserPrompts[1]!, /### \/projects\/b/);
    assert.doesNotMatch(capturedUserPrompts[1]!, /### \/projects\/a/);
    assert.doesNotMatch(capturedUserPrompts[2]!, /### \/projects\/[ab]/);
    assert.match(capturedUserPrompt, /\[Updated: 2026-08-01\]/);
    assert.match(capturedUserPrompt, /\[Updated: 2026-09-02\]/);
    scheduler.stop();
  });

  it('does not mark a failed SDK result with partial text as completed', async () => {
    deleteSetting('dream_last_run_at');
    const onError = mock.fn(() => {});
    const onComplete = mock.fn(() => {});
    const scheduler = new DreamScheduler({
      schedule: '0 3 * * *', memoriesDir, memoryProvider: createMockProvider() as never,
      systemPrompt: '', getRecentMessages: async () => [],
      callAgent: async () => ({ ...emptyQueryResult(), text: 'Partial', is_error: true, errors: ['Provider failed'] }),
      onError, onComplete,
    });
    await scheduler.runAll();
    assert.equal(onError.mock.callCount(), 1);
    assert.equal(onComplete.mock.callCount(), 0);
    assert.equal(getSetting('dream_last_run_at'), undefined);
  });
});
