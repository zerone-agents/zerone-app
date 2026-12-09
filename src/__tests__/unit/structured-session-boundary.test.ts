import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { isGitAvailable, SnapshotEngine } from '@zerone-agent/agent-sdk';
import { POST } from '../../app/api/chat/structured/route';

test('stateless structured endpoint rejects session and resume options before querying', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('must not query'); });
  for (const field of ['resume', 'sessionId', 'sdkSessionId', 'session_id', 'persistSession']) {
    for (const location of ['body', 'options']) {
      const value = { [field]: field === 'persistSession' ? true : 'existing-session' };
      const body = { prompt: 'calculate', outputFormat: { type: 'json_schema', schema: { type: 'object' } }, ...(location === 'body' ? value : { options: value }) };
      const response = await POST(new NextRequest('http://localhost/api/chat/structured', { method: 'POST', body: JSON.stringify(body) }));
      assert.equal(response.status, 400, `${location}.${field}`);
      assert.equal((await response.json()).code, 'STATELESS_ENDPOINT');
    }
  }
  assert.equal(requests, 0);
});

test('stateless structured queries return results without creating workspace snapshots', async t => {
  if (!await isGitAvailable()) {
    t.skip('Git is required to exercise SDK automatic workspace snapshots');
    return;
  }

  const directory = mkdtempSync(path.join(os.tmpdir(), 'structured-no-snapshots-'));
  const providerEnvironment = {
    ZERONE_AGENT_API_TYPE: 'openai-completions',
    ZERONE_AGENT_API_KEY: 'structured-fixture-key',
    ZERONE_AGENT_BASE_URL: 'https://structured-fixture.invalid/v1',
  };
  const previousEnvironment = new Map(Object.keys(providerEnvironment).map(key => [key, process.env[key]]));
  Object.assign(process.env, providerEnvironment);
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });

  // Observe the SDK filesystem boundary without writing or pruning snapshot data.
  const initializeSnapshot = t.mock.method(SnapshotEngine.prototype, 'init', async () => {});
  const trackSnapshot = t.mock.method(SnapshotEngine.prototype, 'track', async () => 'fixture-snapshot');
  const pruneSnapshots = t.mock.method(SnapshotEngine.prototype, 'gc', async () => {});
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    assert.equal(String(url), 'https://structured-fixture.invalid/v1/chat/completions');
    requests.push(String(init?.body));
    return Response.json({
      choices: [{ index: 0, message: { role: 'assistant', content: '{"answer":42}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 5 },
    });
  });

  const response = await POST(new NextRequest('http://localhost/api/chat/structured', {
    method: 'POST',
    body: JSON.stringify({
      prompt: 'Return the answer as JSON.',
      outputFormat: {
        type: 'json_schema',
        schema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] },
      },
      options: { cwd: directory, model: 'gpt-fixture' },
    }),
  }));

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { result: { answer: 42 } });
  assert.equal(requests.length, 1);
  assert.match(requests[0], /Return the answer as JSON\./);
  assert.equal(initializeSnapshot.mock.callCount(), 0);
  assert.equal(trackSnapshot.mock.callCount(), 0);
  assert.equal(pruneSnapshots.mock.callCount(), 0);
});
