import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import type { QueryResult } from '@zerone-agent/agent-sdk';
import { MemorySummary } from '../../lib/memory/summary';
import type { SummaryConfig } from '../../lib/memory/summary';
import { createSessionSearchTool } from '../../lib/memory/session-search-tool';
import type { ChatSession } from '@/types';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalMemoriesDir = process.env.ZERONE_MEMORIES_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* ignore on exit */ }
  }
});

/* eslint-disable @typescript-eslint/no-require-imports */
const { FileMemoryProvider } = require('../../lib/memory/file-provider') as typeof import('../../lib/memory/file-provider');
const { MemoryStore } = require('../../lib/memory/store') as typeof import('../../lib/memory/store');
const { closeDb } = require('../../lib/db') as typeof import('../../lib/db');

function createProvider(): import('../../lib/memory/file-provider').FileMemoryProvider {
  return new FileMemoryProvider(path.join(tmpDir, 'memories'), { footprintSource: 'summary' });
}

function createTools(provider: import('../../lib/memory/file-provider').FileMemoryProvider) {
  return [createSessionSearchTool(provider)];
}

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'session-1',
    title: 'Test',
    working_directory: path.join(tmpDir, 'project'),
    is_user_bound: true,
    agent_id: 'global',
    ...overrides,
  } as ChatSession;
}

function makeConfig(overrides: Partial<SummaryConfig> = {}): SummaryConfig {
  const provider = createProvider();
  return {
    intervalMs: 60000,
    inactivityThresholdMs: 10000,
    memoryProvider: provider,
    tools: createTools(provider),
    callAgent: async () => null,
    getSessions: () => [],
    getLatestMessage: () => undefined,
    getRecentMessages: async () => [],
    ...overrides,
  };
}

function toDbTime(iso: string): string {
  return iso.replace('T', ' ').split('.')[0];
}

describe('MemorySummary', () => {
  it('retries the same pending messages after configuration is fixed and checkpoints a successful no-op', async () => {
    const cursors: string[] = [];
    let invalid = true;
    let queries = 0;
    const summary = new MemorySummary(makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: '2020-01-01T00:00:00Z' }),
      getRecentMessages: async (_id, cursor) => {
        cursors.push(cursor);
        return cursor === new Date(0).toISOString() ? [{ role: 'user', content: 'Pending fact' }] : [];
      },
      prepareRun: () => {
        if (invalid) throw new Error('Selected memory model unavailable');
        return { taskPrompt: 'Prefer stable build conventions.' };
      },
      callAgent: async (system) => {
        queries++;
        assert.match(system, /Prefer stable build conventions/);
        return { text: 'No updates.', messages: [], usage: { input_tokens: 0, output_tokens: 0 }, num_turns: 1, duration_ms: 0 };
      },
    }));
    await summary.reconcileAfterStartup();
    assert.equal(queries, 0);
    invalid = false;
    await summary.reconcileAfterStartup();
    await summary.reconcileAfterStartup();
    assert.equal(queries, 1);
    assert.equal(cursors[0], new Date(0).toISOString());
    assert.notEqual(cursors.at(-1), cursors[0]);
  });
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-summary-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    process.env.ZERONE_MEMORIES_DIR = path.join(tmpDir, 'memories');
    cleanupDirs.push(tmpDir);
    fs.mkdirSync(path.join(tmpDir, 'project'), { recursive: true });
  });

  afterEach(() => {
    closeDb();
    if (originalDataDir === undefined) {
      delete process.env.ZERONE_DATA_DIR;
    } else {
      process.env.ZERONE_DATA_DIR = originalDataDir;
    }
    if (originalMemoriesDir === undefined) {
      delete process.env.ZERONE_MEMORIES_DIR;
    } else {
      process.env.ZERONE_MEMORIES_DIR = originalMemoriesDir;
    }
  });

  it('skips sessions without working directory', async () => {
    let called = false;
    const config = makeConfig({
      getSessions: () => [makeSession({ working_directory: '' })],
      getLatestMessage: () => {
        called = true;
        return undefined;
      },
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();

    assert.equal(called, false);
  });

  it('skips sessions still active within threshold', async () => {
    let called = false;
    const now = toDbTime(new Date().toISOString());
    const config = makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: now }),
      callAgent: async () => {
        called = true;
        return null;
      },
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();

    assert.equal(called, false);
  });

  it('does not start summary work while sleeping and runs a pending scan on resume', async () => {
    let calls = 0;
    let sourceSessionId: string | undefined;
    const now = toDbTime(new Date(Date.now() - 60_000).toISOString());
    const summary = new MemorySummary(makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: now }),
      getRecentMessages: async () => [{ role: 'user', content: 'remember this' }],
      callAgent: async (_system, _user, context) => {
        sourceSessionId = context.sessionId;
        calls++;
        return {
          text: '无需更新', usage: { input_tokens: 0, output_tokens: 0 }, num_turns: 1, duration_ms: 0, messages: [],
        } as QueryResult;
      },
    }));

    await summary.suspendForSystemSleep();
    await (summary as unknown as { tick(): Promise<void> }).tick();
    assert.equal(calls, 0);

    await summary.resumeFromSystemSleep();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);
    summary.stop();
    assert.equal(sourceSessionId, 'session-1');
  });

  it('records a sleep interruption without advancing the summary checkpoint', async () => {
    const now = toDbTime(new Date(Date.now() - 60_000).toISOString());
    let signal: AbortSignal | undefined;
    const summary = new MemorySummary(makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: now }),
      getRecentMessages: async () => [{ role: 'user', content: 'remember this' }],
      callAgent: async (_system, _user, _context, options) => new Promise((_, reject) => {
        signal = options?.abortSignal;
        signal?.addEventListener('abort', () => reject(signal?.reason), { once: true });
      }),
    }));

    const tick = (summary as unknown as { tick(): Promise<void> }).tick();
    await new Promise((resolve) => setImmediate(resolve));
    await summary.suspendForSystemSleep();
    await tick;

    const auditDir = path.join(tmpDir, 'memories', 'summary');
    const files = fs.readdirSync(auditDir).filter((file) => file.endsWith('.json'));
    const audit = JSON.parse(fs.readFileSync(path.join(auditDir, files[0]), 'utf8'));
    assert.equal(audit.status, 'sleep-interrupted');
    assert.equal((summary as unknown as { getCheckpoint(id: string): string | undefined }).getCheckpoint('session-1'), undefined);
    summary.stop();
  });

  it('refuses to summarize if required tools are missing', async () => {
    const provider = createProvider();
    const config = makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: toDbTime(new Date(Date.now() - 20 * 60 * 1000).toISOString()) }),
      getRecentMessages: async () => [{ role: 'user', content: 'hello' }],
      memoryProvider: provider,
      tools: [],
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();

    const events = new MemoryStore().listAudit();
    assert.equal(events.length, 0);
  });

  it('requires MemorySearch alongside Memory and SessionSearch', async () => {
    const provider = createProvider();
    const config = makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: toDbTime(new Date(Date.now() - 20 * 60 * 1000).toISOString()) }),
      getRecentMessages: async () => [{ role: 'user', content: 'hello' }],
      memoryProvider: provider,
      tools: [
        createSessionSearchTool(provider),
      ],
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();

    assert.equal(new MemoryStore().listAudit().length, 0);
  });

  it('includes previous workspace memory snapshot in system prompt', async () => {
    const oldDate = toDbTime(new Date(Date.now() - 20 * 60 * 1000).toISOString());
    const provider = createProvider();
    provider.setWorkspaceDir(path.join(tmpDir, 'project'));
    await provider.add('workspace', '项目使用 pnpm');
    provider.setWorkspaceDir(undefined);

    const captured: { systemPrompt: string; userPrompt: string }[] = [];
    const config = makeConfig({
      memoryProvider: provider,
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: oldDate }),
      getRecentMessages: async () => [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
      ],
      callAgent: async (systemPrompt, userPrompt) => {
        captured.push({ systemPrompt, userPrompt });
        return {
          text: '无需更新',
          num_turns: 1,
          messages: [],
          usage: { input_tokens: 0, output_tokens: 0, totalInputTokens: 0 },
        } as unknown as QueryResult;
      },
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();

    assert.equal(captured.length, 1);
    assert.ok(captured[0].systemPrompt.includes('# Workspace Memory'));
    assert.ok(captured[0].systemPrompt.includes('项目使用 pnpm'));
    assert.match(captured[0].systemPrompt, /\[Updated: \d{4}-\d{2}-\d{2}\]/);
    assert.ok(captured[0].userPrompt.includes(path.join(tmpDir, 'project')));
  });

  it('summarizes inactive sessions with new messages', async () => {
    const oldDate = toDbTime(new Date(Date.now() - 20 * 60 * 1000).toISOString());
    const captured: { systemPrompt: string; userPrompt: string; tools: string[] }[] = [];
    const config = makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: oldDate }),
      getRecentMessages: async () => [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
      ],
      callAgent: async (systemPrompt, userPrompt, context) => {
        captured.push({ systemPrompt, userPrompt, tools: context.tools.map((t) => t.name) });
        return {
          text: '无需更新',
          num_turns: 1,
          messages: [],
          summary: { toolCallCount: 1 },
          usage: { input_tokens: 0, output_tokens: 0, totalInputTokens: 0 },
        } as unknown as QueryResult;
      },
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();

    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0].tools, ['SessionSearch']);
  });

  it('writes a compact summary audit record without the conversation transcript', async () => {
    const oldDate = toDbTime(new Date(Date.now() - 20 * 60 * 1000).toISOString());
    const config = makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: oldDate }),
      getRecentMessages: async () => [{ role: 'user', content: 'private transcript content' }],
      callAgent: async () => ({
        text: '无需更新',
        num_turns: 1,
        messages: [],
        usage: { input_tokens: 0, output_tokens: 0, totalInputTokens: 0 },
      } as unknown as QueryResult),
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();

    const auditDir = path.join(tmpDir, 'memories', 'summary');
    const files = fs.readdirSync(auditDir).filter((file) => file.endsWith('.json'));
    assert.equal(files.length, 1);
    const record = JSON.parse(fs.readFileSync(path.join(auditDir, files[0]), 'utf-8'));
    assert.equal(record.sessionId, 'session-1');
    assert.equal(record.workingDirectory, path.join(tmpDir, 'project'));
    assert.equal(record.analysisText, '无需更新');
    assert.equal(record.durationMs >= 0, true);
    assert.equal(JSON.stringify(record).includes('private transcript content'), false);
  });

  it('does not summarize same messages twice', async () => {
    const oldDate = toDbTime(new Date(Date.now() - 20 * 60 * 1000).toISOString());
    let callCount = 0;
    const config = makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: async () => ({ createdAt: oldDate }),
      getRecentMessages: async (sessionId, afterTime) => {
        const messageTime = new Date(oldDate).getTime();
        const after = new Date(afterTime).getTime();
        if (after > messageTime) {
          return [];
        }
        return [{ role: 'user', content: 'hello' }];
      },
      callAgent: async () => {
        callCount++;
        return {
          text: '无需更新',
          num_turns: 1,
          messages: [],
          usage: { input_tokens: 0, output_tokens: 0, totalInputTokens: 0 },
        } as unknown as QueryResult;
      },
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();
    await (summary as unknown as { tick(): Promise<void> }).tick();

    assert.equal(callCount, 1);
  });

  it('summarizes only messages newer than last run', async () => {
    const oldDate = toDbTime(new Date(Date.now() - 20 * 60 * 1000).toISOString());
    const capturedAfterTime: string[] = [];
    const config = makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: oldDate }),
      getRecentMessages: async (sessionId, afterTime) => {
        capturedAfterTime.push(afterTime);
        return [
          { role: 'user', content: 'old message' },
          { role: 'user', content: 'new message' },
        ];
      },
      callAgent: async () => ({
        text: '无需更新',
        num_turns: 1,
        messages: [],
        usage: { input_tokens: 0, output_tokens: 0, totalInputTokens: 0 },
      } as unknown as QueryResult),
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();
    await (summary as unknown as { tick(): Promise<void> }).tick();

    assert.equal(capturedAfterTime.length, 2);
    const first = capturedAfterTime[0];
    const second = capturedAfterTime[1];
    assert.ok(new Date(second).getTime() > new Date(first).getTime());
  });

  it('retries failed agent calls', async () => {
    const oldDate = toDbTime(new Date(Date.now() - 20 * 60 * 1000).toISOString());
    let callCount = 0;
    const config = makeConfig({
      getSessions: () => [makeSession()],
      getLatestMessage: () => ({ createdAt: oldDate }),
      getRecentMessages: async () => [{ role: 'user', content: 'hello' }],
      callAgent: async () => {
        callCount++;
        if (callCount < 2) {
          throw new Error('temporary failure');
        }
        return {
          text: '无需更新',
          num_turns: 1,
          messages: [],
          usage: { input_tokens: 0, output_tokens: 0, totalInputTokens: 0 },
        } as unknown as QueryResult;
      },
    });

    const summary = new MemorySummary(config);
    await (summary as unknown as { tick(): Promise<void> }).tick();

    assert.equal(callCount, 2);
  });

  it('starts and stops interval timer', () => {
    const summary = new MemorySummary(makeConfig());
    summary.start();
    summary.stop();
    summary.destroy();
    assert.ok(true);
  });
});
