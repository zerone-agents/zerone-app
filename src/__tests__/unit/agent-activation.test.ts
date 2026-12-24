import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { RemoteAgent } from '../../types';

function makeAgent(overrides: Partial<RemoteAgent> = {}): RemoteAgent {
  return {
    id: 'test-agent',
    name: 'test-agent',
    contentHash: '',
    config: {
      systemPrompt: '',
      allowedTools: [],
      permissionMode: 'auto',
      maxTurns: 50,
      defaultSkills: [],
      title: { zh: 'Test' },
      description: { zh: '' },
      iconName: '',
      iconBgColor: '',
      iconColor: '',
    },
    subagents: [],
    tools: [],
    skills: [],
    enabled: true,
    isDefault: false,
    ...overrides,
  };
}

function mockFetchResponse(
  handler: (url: string, opts?: RequestInit) => { ok: boolean; json: () => Promise<unknown> }
) {
  return ((url: string, opts?: RequestInit) =>
    Promise.resolve(handler(url, opts))) as unknown as typeof fetch;
}

describe('agent-activation', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('shouldSkipDefaultSkillInstall', async () => {
    const { shouldSkipDefaultSkillInstall } = await import('../../lib/agent-activation');

    it('skips a previously uninstalled package even when its files are absent', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: true, json: async () => ({ installed: false, uninstalled: true }),
      }));
      assert.equal(await shouldSkipDefaultSkillInstall('test-skill'), true);
    });

    it('returns true when API returns installed=true', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: true,
        json: () => Promise.resolve({ installed: true }),
      }));
      assert.equal(await shouldSkipDefaultSkillInstall('test-skill'), true);
    });

    it('returns false when API returns installed=false', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: true,
        json: () => Promise.resolve({ installed: false }),
      }));
      assert.equal(await shouldSkipDefaultSkillInstall('test-skill'), false);
    });

    it('returns false when response is not ok', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: false,
        json: () => Promise.resolve({}),
      }));
      assert.equal(await shouldSkipDefaultSkillInstall('test-skill'), false);
    });

    it('returns false on fetch error', async () => {
      globalThis.fetch = (() => Promise.reject(new Error('network fail'))) as unknown as typeof fetch;
      assert.equal(await shouldSkipDefaultSkillInstall('test-skill'), false);
    });

    it('encodes skill name in URL', async () => {
      let calledUrl = '';
      globalThis.fetch = ((url: string) => {
        calledUrl = url;
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ installed: false }) });
      }) as unknown as typeof fetch;
      await shouldSkipDefaultSkillInstall('skill with spaces');
      assert.ok(calledUrl.includes('skill%20with%20spaces'));
    });
  });

  describe('installCloudSkill', async () => {
    const { installCloudSkill } = await import('../../lib/agent-activation');

    it('returns true when response is ok', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: true,
        json: () => Promise.resolve({}),
      }));
      assert.equal((await installCloudSkill({ name: 'skill-a', url: 'http://example.com/skill' })).ok, true);
    });

    it('returns false when response is not ok', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: false,
        json: () => Promise.resolve({}),
      }));
      assert.equal((await installCloudSkill({ name: 'skill-a', url: 'http://example.com/skill' })).ok, false);
    });

    it('returns false on fetch error', async () => {
      globalThis.fetch = (() => Promise.reject(new Error('fail'))) as unknown as typeof fetch;
      assert.equal((await installCloudSkill({ name: 'skill-a', url: 'http://example.com/skill' })).ok, false);
    });

    it('sends POST with correct body', async () => {
      let capturedBody: string | null = null;
      globalThis.fetch = ((_url: string, opts?: RequestInit) => {
        capturedBody = opts?.body as string | null;
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      }) as unknown as typeof fetch;
      await installCloudSkill({ name: 'my-skill', url: 'http://cdn.example.com/skill.tar.gz', fileHash: 'abc123' });
      const parsed = JSON.parse(capturedBody!);
      assert.equal(parsed.name, 'my-skill');
      assert.equal(parsed.url, 'http://cdn.example.com/skill.tar.gz');
      assert.equal(parsed.fileHash, 'abc123');
      assert.equal(parsed.automatic, true);
    });
  });

  describe('persistActivation', async () => {
    const { persistActivation } = await import('../../lib/agent-activation');

    it('does not throw on success', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: true,
        json: () => Promise.resolve({}),
      }));
      await assert.doesNotReject(() => persistActivation('agent-1', true));
    });

    it('does not throw on fetch error', async () => {
      globalThis.fetch = (() => Promise.reject(new Error('fail'))) as unknown as typeof fetch;
      await assert.doesNotReject(() => persistActivation('agent-1', false));
    });

    it('sends correct POST body', async () => {
      let capturedBody: string | null = null;
      globalThis.fetch = ((_url: string, opts?: RequestInit) => {
        capturedBody = opts?.body as string | null;
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      }) as unknown as typeof fetch;
      await persistActivation('agent-x', true);
      const parsed = JSON.parse(capturedBody!);
      assert.equal(parsed.agentId, 'agent-x');
      assert.equal(parsed.isActive, true);
    });
  });

  describe('initializeAgentSkills', async () => {
    const { initializeAgentSkills } = await import('../../lib/agent-activation');

    it('initializes missing skill state through the agent-specific endpoint', async () => {
      let capturedUrl = '';
      let capturedMethod = '';
      globalThis.fetch = ((url: string, opts?: RequestInit) => {
        capturedUrl = url;
        capturedMethod = opts?.method ?? '';
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      }) as unknown as typeof fetch;

      await initializeAgentSkills('agent with spaces');

      assert.equal(capturedUrl, '/api/agents/agent%20with%20spaces/initialize-skills');
      assert.equal(capturedMethod, 'POST');
    });
  });

  describe('loadActivationStates', async () => {
    const { loadActivationStates } = await import('../../lib/agent-activation');

    it('returns states from API', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: true,
        json: () => Promise.resolve({ states: { agent1: true, agent2: false } }),
      }));
      assert.deepEqual(await loadActivationStates(), { agent1: true, agent2: false });
    });

    it('returns empty object when response is not ok', async () => {
      globalThis.fetch = mockFetchResponse(() => ({
        ok: false,
        json: () => Promise.resolve({}),
      }));
      assert.deepEqual(await loadActivationStates(), {});
    });

    it('returns empty object on fetch failure', async () => {
      globalThis.fetch = (() => Promise.reject(new Error('fail'))) as unknown as typeof fetch;
      assert.deepEqual(await loadActivationStates(), {});
    });
  });

  describe('activateAgentSkills', async () => {
    const { activateAgentSkills } = await import('../../lib/agent-activation');

    it('returns success immediately when no skills', async () => {
      const result = await activateAgentSkills(makeAgent());
      assert.equal(result.success, true);
      assert.equal(result.completedCount, 0);
      assert.equal(result.totalCount, 0);
    });

    it('returns success immediately when defaultSkills is empty array', async () => {
      const result = await activateAgentSkills(makeAgent());
      assert.equal(result.success, true);
      assert.equal(result.completedCount, 0);
      assert.equal(result.totalCount, 0);
    });

    it('processes all skills and reports progress', async () => {
      globalThis.fetch = mockFetchResponse((url: string) => {
        if (url.includes('check-installed')) {
          return { ok: true, json: () => Promise.resolve({ installed: true }) };
        }
        return { ok: true, json: () => Promise.resolve({}) };
      });

      const agent = makeAgent({
        config: {
          ...makeAgent().config,
          defaultSkills: ['skill-a', 'skill-b', 'skill-c'],
        },
      });

      const progresses: Array<{ completedCount: number; totalCount: number }> = [];
      const result = await activateAgentSkills(agent, (p) =>
        progresses.push({ completedCount: p.completedCount, totalCount: p.totalCount })
      );

      assert.equal(result.success, true);
      assert.equal(result.completedCount, 3);
      assert.equal(result.totalCount, 3);
      assert.equal(progresses.length, 3);
      assert.equal(progresses[0].completedCount, 1);
      assert.equal(progresses[1].completedCount, 2);
      assert.equal(progresses[2].completedCount, 3);
    });

    it('works without onProgress callback', async () => {
      globalThis.fetch = mockFetchResponse((url: string) => {
        if (url.includes('check-installed')) {
          return { ok: true, json: () => Promise.resolve({ installed: true }) };
        }
        return { ok: true, json: () => Promise.resolve({}) };
      });

      const agent = makeAgent({
        config: {
          ...makeAgent().config,
          defaultSkills: ['skill-x'],
        },
      });

      const result = await activateAgentSkills(agent);
      assert.equal(result.success, true);
      assert.equal(result.completedCount, 1);
      assert.equal(result.totalCount, 1);
    });

    it('handles skills that are not installed (fetchSkillMeta falls back gracefully)', async () => {
      globalThis.fetch = mockFetchResponse((url: string) => {
        if (url.includes('check-installed')) {
          return { ok: true, json: () => Promise.resolve({ installed: false }) };
        }
        return { ok: true, json: () => Promise.resolve({}) };
      });

      const agent = makeAgent({
        config: {
          ...makeAgent().config,
          defaultSkills: ['missing-skill'],
        },
      });

      const result = await activateAgentSkills(agent);
      assert.equal(result.success, true);
      assert.equal(result.completedCount, 1);
      assert.equal(result.totalCount, 1);
    });
  });
});
