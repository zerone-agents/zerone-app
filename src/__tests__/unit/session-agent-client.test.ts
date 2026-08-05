import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { persistSessionAgent } from '../../lib/session-agent-client';
import { clearAllSessionCache, getSessionCache, setSessionCache } from '../../lib/session-cache';
import type { CachedSession } from '../../lib/session-cache';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearAllSessionCache();
});

function cachedSession(agentId: string): CachedSession {
  return {
    messages: [],
    hasMore: false,
    cachedAt: 1,
    sessionInfo: {
      title: 'Test',
      model: 'model',
      providerId: 'provider',
      workspaceDirectory: '',
      workingDirectory: '',
      permissionProfile: 'default',
      agentId,
      isUserBound: false,
    },
  };
}

describe('persistSessionAgent', () => {
  it('returns true only after the session agent update succeeds', async () => {
    let requestBody = '';
    globalThis.fetch = async (_input, init) => {
      requestBody = String(init?.body);
      return new Response(null, { status: 200 });
    };

    assert.equal(await persistSessionAgent('session-1', 'research'), true);
    assert.equal(requestBody, JSON.stringify({ agent_id: 'research' }));
  });

  it('updates the cached session agent after a successful update', async () => {
    setSessionCache('session-1', cachedSession('general'));
    globalThis.fetch = async () => new Response(null, { status: 200 });

    await persistSessionAgent('session-1', 'research');

    assert.equal(getSessionCache('session-1')?.sessionInfo.agentId, 'research');
  });

  it('persists the visible session configuration with an Agent switch', async () => {
    let requestBody = '';
    globalThis.fetch = async (_input, init) => {
      requestBody = String(init?.body);
      return new Response(null, { status: 200 });
    };

    assert.equal(await persistSessionAgent('session-1', 'research', {
      providerId: 'provider-a',
      modelSelectionId: 'selection-a',
      model: 'model-a',
      effort: 'high',
      permissionProfile: 'full_access',
    }), true);
    assert.equal(requestBody, JSON.stringify({
      agent_id: 'research',
      provider_id: 'provider-a',
      model_selection_id: 'selection-a',
      model: 'model-a',
      effort: 'high',
      permission_profile: 'full_access',
    }));
  });

  it('keeps the current selection when the session agent update fails', async () => {
    globalThis.fetch = async () => new Response(null, { status: 500 });

    assert.equal(await persistSessionAgent('session-1', null), false);
  });
});
