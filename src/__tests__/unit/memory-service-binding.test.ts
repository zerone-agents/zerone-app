import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MemoryInvocationContext, MemoryService } from '@zerone-agent/agent-sdk';
import { restrictMemoryService } from '../../lib/memory/service';

function capturingService(contexts: MemoryInvocationContext[]): MemoryService {
  return {
    start: async () => {},
    stop: async () => {},
    admin: {} as MemoryService['admin'],
    bind: async (context) => {
      contexts.push(context);
      return {} as Awaited<ReturnType<MemoryService['bind']>>;
    },
  };
}

describe('restricted MemoryService workspace binding', () => {
  it('removes the SDK tool cwd when the App resolved no usable workspace', async () => {
    const contexts: MemoryInvocationContext[] = [];
    const service = restrictMemoryService(capturingService(contexts), {}, undefined, null);
    await service.bind({ actor: 'session', workspace: '/' });
    assert.equal(contexts[0]?.workspace, undefined);
  });

  it('pins SDK tool calls to the requested workspace instead of a fallback cwd', async () => {
    const contexts: MemoryInvocationContext[] = [];
    const service = restrictMemoryService(capturingService(contexts), {}, undefined, '/requested/project');
    await service.bind({ actor: 'session', workspace: '/fallback/home' });
    assert.equal(contexts[0]?.workspace, '/requested/project');
  });

  it('pins Summary calls to the summarized workspace and actor', async () => {
    const contexts: MemoryInvocationContext[] = [];
    const service = restrictMemoryService(
      capturingService(contexts), { writableScopes: ['workspace'] }, 'summary', '/project/a',
    );
    await service.bind({ actor: 'session', workspace: '/server/cwd' });
    assert.deepEqual(contexts[0], { actor: 'summary', workspace: '/project/a' });
  });
});
