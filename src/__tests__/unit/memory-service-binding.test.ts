import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  InMemoryMemoryStorage,
  MemoryValidationError,
  createMemoryService,
  type MemoryInvocationContext,
  type MemoryService,
} from '@zerone-agent/agent-sdk';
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

  it('enforces the Agent-only 500 weighted-character record limit', async () => {
    const source = createMemoryService({ storage: new InMemoryMemoryStorage() });
    await source.start();
    try {
      const service = restrictMemoryService(source, {}, undefined, null, 500);
      const session = await service.bind({ actor: 'session', workspace: '/' });
      const expectedMessage = 'Memory content exceeds the Agent record limit (500 weighted characters). Shorten it to only durable information with genuine future value. Remove activity logs, implementation details, and facts that are cheap to rediscover. If nothing essential remains, skip this memory operation.';
      await assert.rejects(
        () => session.add({ scope: 'global', content: '中'.repeat(251), importance: 50 }),
        (error) => error instanceof MemoryValidationError
          && error.findings.some((finding) => finding.code === 'content.exceeds_agent_record_limit'
            && finding.message === expectedMessage),
      );
      const added = await session.add({ scope: 'global', content: 'durable fact', importance: 50 });
      assert.ok(added.record);
      await assert.rejects(
        () => session.replace(added.record!.id, added.record!.revision, { content: '中'.repeat(251) }),
        (error) => error instanceof MemoryValidationError
          && error.findings.some((finding) => finding.code === 'content.exceeds_agent_record_limit'
            && finding.message === expectedMessage),
      );
      assert.equal((await source.admin.queryRecords({})).length, 1);
    } finally {
      await source.stop();
    }
  });
});
