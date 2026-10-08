import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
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
