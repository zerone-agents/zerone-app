import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import { createAgent, type AgentDefinition } from '@zerone-agent/agent-sdk';
import { WriteCoordinator } from '@zerone-agent/agent-sdk/store';
import { buildSubagentDefinitions } from '../../lib/agent-client/resolve-config';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createTestSessionStore } from './helpers/session-store-fixture';

interface ProviderRequest {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
}

function systemPrompt(request: ProviderRequest): string {
  return request.messages
    .filter((message) => message.role === 'system')
    .map((message) => typeof message.content === 'string' ? message.content : JSON.stringify(message.content))
    .join('\n');
}

async function checkChildPrompt(t: TestContext, toolName: 'Task' | 'MultiTask', named: boolean) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'zerone-subagent-prompt-'));
  // Existing installations can still contain the old default or equivalent custom instructions.
  const inheritedInstruction = 'When starting a task, use TodoWrite to outline what you plan to do next.';
  writeFileSync(path.join(directory, 'AGENTS.md'), inheritedInstruction);
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  installSessionStoreSchema(db);
  const store = createTestSessionStore(db);
  const coordinator = new WriteCoordinator({ store });
  const parentRequests: ProviderRequest[] = [];
  const childRequests: ProviderRequest[] = [];

  // Only the provider boundary is mocked. Delegation, child prompts, and persistence are real.
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const request: ProviderRequest = JSON.parse(String(init?.body));
    const isParent = request.tools?.some((tool) => tool.function.name === toolName);
    const requests = isParent ? parentRequests : childRequests;
    requests.push(request);
    const delegate = isParent && requests.length === 1;
    const task = {
      prompt: 'Complete the assigned task.',
      description: 'Check the child prompt',
      subagent_type: 'General',
      ...(named ? { subagent_name: 'child' } : {}),
    };
    const delta = delegate
      ? { tool_calls: [{ index: 0, id: 'task-1', type: 'function', function: {
        name: toolName,
        arguments: JSON.stringify(toolName === 'MultiTask' ? { tasks: [task] } : task),
      } }] }
      : { content: isParent ? 'Parent completed.' : 'Child completed.' };
    return new Response([
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}`,
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: delegate ? 'tool_calls' : 'stop' }] })}`,
      'data: [DONE]',
    ].join('\n\n') + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });

  const mainDefinition: AgentDefinition = {
    description: 'parent',
    prompt: 'Complete the user task.',
    appendPrompt: 'Keep the existing child instructions.',
    capabilities: { allowedTools: [toolName, 'Read', 'TodoWrite'] },
  };
  const agent = createAgent({
    cwd: directory,
    apiType: 'openai-completions',
    apiKey: 'test-not-a-real-key',
    baseURL: 'https://no-network.invalid/v1',
    model: 'test',
    settingSources: ['project'],
    enableFileRevert: false,
    includePartialMessages: true,
    agentId: 'parent-agent',
    sessionId: 'parent-session',
    ownership: { rootSessionId: 'parent-session' },
    agent: mainDefinition,
    subAgents: buildSubagentDefinitions(named ? {
      child: {
        description: 'child',
        prompt: 'Complete your assigned work.',
        appendPrompt: 'Keep the existing child instructions.',
        capabilities: { allowedTools: ['Read', 'TodoWrite'] },
      },
    } : {}, mainDefinition, 'parent-agent'),
    permissionMode: 'bypassPermissions',
    store,
    coordinator,
  });

  try {
    const errors: unknown[] = [];
    for await (const event of agent.query('Delegate an isolated task.')) {
      if (event.type === 'result' && event.subtype === 'error') errors.push(event);
    }
    assert.deepEqual(errors, []);
    assert.equal(childRequests.length, 1, `${toolName} must actually reach the child provider`);
    const child = childRequests[0];
    assert.deepEqual(child.tools?.map((tool) => tool.function.name), ['Read']);
    const childSystem = systemPrompt(child);
    assert.ok(childSystem.includes(inheritedInstruction), 'Existing user instructions remain intact');
    assert.match(childSystem, /TodoWrite is not available to you\. Do not call or try to discover TodoWrite/);
    assert.ok(childSystem.indexOf('TodoWrite is not available') > childSystem.indexOf(inheritedInstruction));
    assert.ok(childSystem.indexOf('TodoWrite is not available') > childSystem.indexOf('Keep the existing child instructions.'));
    assert.ok(parentRequests[0].tools?.some((tool) => tool.function.name === 'TodoWrite'));
    assert.doesNotMatch(systemPrompt(parentRequests[0]), /TodoWrite is not available to you/);
  } finally {
    await agent.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const toolName of ['Task', 'MultiTask'] as const) {
  for (const named of [true, false]) {
    it(`${toolName} ${named ? 'named' : 'fallback'} child overrides inherited TodoWrite instructions without changing the parent`, async (t) => {
      await checkChildPrompt(t, toolName, named);
    });
  }
}
