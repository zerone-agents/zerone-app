import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { persistSessionAgent } from '../../lib/session-agent-client';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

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

  it('keeps the current selection when the session agent update fails', async () => {
    globalThis.fetch = async () => new Response(null, { status: 500 });

    assert.equal(await persistSessionAgent('session-1', null), false);
  });
});
