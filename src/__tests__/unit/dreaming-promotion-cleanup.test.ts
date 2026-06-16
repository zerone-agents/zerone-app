import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import type { QueryResult, Message } from '@zerone-agent/open-agent-sdk';

const testMemoriesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-dream-memories-test-'));
process.env.YIONE_MEMORIES_DIR = testMemoriesDir;
process.env.YIONE_DISABLE_MEMORY_FOOTPRINTS = 'true';

/* eslint-disable @typescript-eslint/no-require-imports */
const { DreamEngine } = require('../../lib/dreaming/dream-engine') as typeof import('../../lib/dreaming/dream-engine');
const { WorkspaceMemoryProvider } = require('../../lib/memory/workspace-provider') as typeof import('../../lib/memory/workspace-provider');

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
    messages.push({
      type: 'user',
      message: {
        role: 'user',
        content: toolCalls.map((tc, i) => ({
          type: 'tool_result' as const,
          tool_use_id: `tool-${i}`,
          content: `ok: ${tc.action}`,
          is_error: false,
        })),
      },
      uuid: 'msg-2',
      timestamp: new Date().toISOString(),
    });
  }
  return {
    text: 'analysis',
    usage: { input_tokens: 100, output_tokens: 50 },
    num_turns: 2,
    duration_ms: 500,
    messages,
  };
}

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

describe('DreamEngine promotion cleanup', () => {
  const workspaceDir = path.join(os.tmpdir(), 'yione-dream-promo-test');
  const workspacesDir = path.join(os.tmpdir(), `yione-test-workspaces-${Date.now()}`);
  const workspaceProvider = new WorkspaceMemoryProvider();
  const mockProvider = createMockProvider();

  before(async () => {
    await workspaceProvider.add(workspaceDir, 'global', '待晋升的事实');
    await workspaceProvider.add(workspaceDir, 'global', '另一条不晋升的');

    mockProvider.getAgentWorkspaceEntries.mock.mockImplementation(() => ([{
      workDir: workspaceDir,
      entries: [
        { id: 'a', target: 'memory', agentName: 'global', content: '待晋升的事实', createdAt: '', updatedAt: '' },
        { id: 'b', target: 'memory', agentName: 'global', content: '另一条不晋升的', createdAt: '', updatedAt: '' },
      ],
    }]) as never);
  });

  after(() => {
    try {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
      fs.rmSync(testMemoriesDir, { recursive: true, force: true });
    } catch { /* ignore */ }
  });

  it('removes promoted workspace entries that exactly match Memory.add content', async () => {
    const engine = new DreamEngine({
      agentId: 'global',
      agentName: 'global',
      systemPrompt: '',
      memoryProvider: mockProvider as never,
      callAgent: () => Promise.resolve(createQueryResult([
        { action: 'add', target: 'memory', content: '待晋升的事实' },
        { action: 'add', target: 'memory', content: '全新条目' },
      ])),
      getRecentMessages: () => Promise.resolve([]),
      workspaceProvider,
    });

    const result = await engine.run();
    assert.ok(result);

    const remaining = workspaceProvider.readAll(workspaceDir);
    assert.ok(!remaining.includes('待晋升的事实'), 'promoted entry should be removed');
    assert.ok(remaining.includes('另一条不晋升的'), 'non-promoted entry should remain');

    const cleanup = result!.promotedCleanups.find((c) => c.workDir === workspaceDir);
    assert.ok(cleanup);
    assert.equal(cleanup!.removedCount, 1);

    const addedCall = result!.toolCalls.find((c) => c.content === '待晋升的事实');
    assert.ok(addedCall);
    assert.equal(addedCall!.promotedFromWorkspace, true);
  });

  it('marks tool calls as not promotedFromWorkspace for content not in workspace', async () => {
    const engine = new DreamEngine({
      agentId: 'global',
      agentName: 'global',
      systemPrompt: '',
      memoryProvider: mockProvider as never,
      callAgent: () => Promise.resolve(createQueryResult([
        { action: 'add', target: 'memory', content: '新事实' },
      ])),
      getRecentMessages: () => Promise.resolve([]),
      workspaceProvider,
    });

    const result = await engine.run();
    assert.ok(result);
    const addedCall = result!.toolCalls.find((c) => c.content === '新事实');
    assert.ok(addedCall);
    assert.equal(addedCall!.promotedFromWorkspace, false);
  });
});
