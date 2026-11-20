import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DreamEngine } from '../../lib/dreaming/dream-engine';
import type { DreamingConfig } from '../../lib/dreaming/dream-types';

for (const mode of ['missing', 'throw'] as const) {
  test(`retains recovery audit when the final pass is ${mode}`, async () => {
    const stats = { used: 0, limit: 100, percentage: 0 };
    const engine = new DreamEngine({
      systemPrompt: '', auditDir: process.env.ZERONE_DATA_DIR,
      memoryProvider: {
        getAll: async () => [], getStats: async () => stats, getAgentWorkspaceEntries: () => [],
      } as unknown as DreamingConfig['memoryProvider'],
      getRecentMessages: async () => [],
      resumePromotions: async () => [{ status: 'completed', workDir: '/project' }],
      callAgent: async () => {
        if (mode === 'throw') throw new Error('Provider disconnected');
        return null;
      },
    });
    const result = await engine.run();
    assert.equal(result?.status, 'failed');
    assert.equal(result.toolCalls[0]?.action, 'resume-promotion');
    assert.equal(result.toolCalls[0]?.ok, true);
  });
}

test('pairs streamed memory results by tool ID and labels missing outcomes', async () => {
  const stats = { used: 0, limit: 100, percentage: 0 };
  const engine = new DreamEngine({
    systemPrompt: '', auditDir: process.env.ZERONE_DATA_DIR,
    memoryProvider: {
      getAll: async () => [], getStats: async () => stats, getAgentWorkspaceEntries: () => [],
    } as unknown as DreamingConfig['memoryProvider'],
    getRecentMessages: async () => [],
    callAgent: async () => ({
      text: '',
      messages: [{ type: 'assistant', uuid: 'message', timestamp: '', message: {
        role: 'assistant',
        content: ['first', 'second', 'third'].map((id) => ({
          type: 'tool_use' as const, id, name: 'Memory', input: { action: 'add', target: 'memory' },
        })),
      } }],
      toolResults: [
        { tool_use_id: 'second', tool_name: 'Memory', output: 'Rejected', is_error: true },
        { tool_use_id: 'first', tool_name: 'Memory', output: 'Saved' },
      ],
    } as Awaited<ReturnType<DreamingConfig['callAgent']>>),
  });
  const result = await engine.run();
  assert.deepEqual(result?.toolCalls.map(({ outcome, pass, message }) => [outcome, pass, message]), [
    ['succeeded', 'global', 'Saved'],
    ['rejected', 'global', 'Rejected'],
    ['missing', 'global', 'no result'],
  ]);
});

test('only the final global pass receives recent cross-session conversation', async () => {
  const passes: Array<string | undefined> = [];
  const contexts: string[] = [];
  const instructions: string[] = [];
  let settingsReads = 0;
  const promoted: string[] = [];
  const stats = { used: 0, limit: 100, percentage: 0 };
  const provider = {
    getAll: async () => [],
    getStats: async () => stats,
    getAgentWorkspaceEntries: () => ['/project-a', '/project-b'].map((workDir) => ({
      workspaceId: `stored:${workDir}`, workDir, entries: [{ id: workDir, revision: 1, content: 'Project convention', updatedAt: '2026-11-20T00:00:00Z' }],
    })),
  } as unknown as DreamingConfig['memoryProvider'];
  const engine = new DreamEngine({
    systemPrompt: '', memoryProvider: provider,
    prepareRun: () => {
      settingsReads++;
      return { taskPrompt: 'Prioritize verified deployment constraints.' };
    },
    auditDir: process.env.ZERONE_DATA_DIR,
    getRecentMessages: async () => [{ role: 'user', content: 'cross-session sentinel' }],
    promote: async (source) => {
      assert.equal(source.workspaceId, 'stored:/project-a');
      promoted.push(source.recordId);
      return { status: 'completed' };
    },
    callAgent: async (system, prompt, options) => {
      instructions.push(system);
      passes.push(options?.workspace);
      contexts.push(prompt);
      const text = options?.workspace
        ? JSON.stringify({ nominate: [options.workspace, '/outside'] })
        : JSON.stringify({ approve: [1, 1, 99] });
      return { text, messages: [] };
    },
  });
  await engine.run();
  assert.deepEqual(passes, ['/project-a', '/project-b', undefined]);
  assert.deepEqual(contexts.map((prompt) => prompt.includes('cross-session sentinel')), [false, false, true]);
  assert.equal(settingsReads, 1);
  assert.deepEqual(promoted, ['/project-a']);
  for (const system of instructions) {
    assert.match(system, /Prioritize verified deployment constraints/);
    assert.match(system, /500 weighted characters/);
  }
});
