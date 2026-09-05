import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  QueryEngine,
  resolveAgent,
} from '@zerone-agent/agent-sdk';
import type {
  AgentDefinition,
  RuntimeEnvironment,
} from '@zerone-agent/agent-sdk';
import { createAgentToolServices } from '../../lib/agent-client/tool-services';

describe('open-agent-sdk parallel tool results', () => {
  it('emits the short tool result before a concurrent long tool finishes', async () => {
    let providerPass = 0;
    let longToolFinishedAt = 0;

    const provider = {
      apiType: 'anthropic-messages' as const,
      async createMessage() {
        throw new Error('The streaming provider path is expected');
      },
      async *createMessageStream() {
        if (providerPass++ === 0) {
          yield { type: 'tool_use' as const, index: 0, id: 'short-tool', name: 'short', input: '{}' };
          yield { type: 'tool_use' as const, index: 1, id: 'long-tool', name: 'long', input: '{}' };
        } else {
          yield { type: 'text' as const, index: 0, delta: 'done' };
        }
        yield { type: 'done' as const, index: -1 };
      },
    };

    const shortTool = {
      name: 'short',
      description: 'Completes quickly',
      inputSchema: { type: 'object' as const, properties: {} },
      isReadOnly: () => true,
      async call() {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { type: 'tool_result' as const, tool_use_id: '', content: 'short complete' };
      },
    };
    const longTool = {
      name: 'long',
      description: 'Completes slowly',
      inputSchema: { type: 'object' as const, properties: {} },
      isReadOnly: () => true,
      async call() {
        await new Promise((resolve) => setTimeout(resolve, 200));
        longToolFinishedAt = Date.now();
        return { type: 'tool_result' as const, tool_use_id: '', content: 'long complete' };
      },
    };

    const definition: AgentDefinition = {
      description: 'Parallel tool streaming test agent',
      prompt: '',
      capabilities: { allowedTools: [], customTools: [shortTool, longTool] },
      maxTurns: 5,
    };
    const runtime: RuntimeEnvironment = {
      provider,
      model: 'test-model',
      maxTokens: 100,
      cwd: process.cwd(),
      toolServices: createAgentToolServices(),
      subprocessEnv: {},
    };

    const engine = new QueryEngine({
      runtime,
      resolved: resolveAgent(runtime, definition.capabilities ?? {}, definition),
      maxTurns: 5,
      canUseTool: async () => ({ behavior: 'allow' as const }),
      includePartialMessages: true,
      agentId: 'test',
      maxStreamRetries: 0,
    });

    let shortResultAt = 0;
    for await (const message of engine.submitMessage('run both tools')) {
      if (message.type === 'tool_result' && message.result.tool_use_id === 'short-tool') {
        shortResultAt = Date.now();
      }
    }

    assert.ok(shortResultAt > 0, 'the short tool result should be streamed');
    assert.ok(longToolFinishedAt > 0, 'the long tool should finish');
    assert.ok(
      shortResultAt < longToolFinishedAt,
      'the short tool result must reach the application before the long tool finishes',
    );
  });
});
