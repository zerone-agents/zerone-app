import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FetchSyncTransport, SyncHTTPError } from '../../lib/sync/v2/transport';
import { digestEnvelope, type Envelope, type TargetKey } from '../../lib/sync/v2/protocol';

const target: TargetKey = { serverIdentity: 'hub', origin: 'https://hub.example', tenantId: 't', userId: 'u' };
const sourceId = '11111111-1111-1111-1111-111111111111';
const snapshotId = '22222222-2222-2222-2222-222222222222';
const credentials = { token: 'test-token' };
const claimed = { sourceId, version: '0', status: 'claimed-empty' };
const active = { sourceId, version: '9223372036854775807', snapshotId, digest: 'a'.repeat(64), kind: 'replace', status: 'active' };

test('transport uses v2 bare responses and treats 409 PUT as protocol state, never acknowledgement by HTTP alone', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const replies = [
    Response.json({ protocolVersions: [2], projectionVersions: [1], digestAlgorithm: 'sha256-jcs-rfc8785', maxRequestBytes: 8388608, tombstone: true, serverIdentity: 'hub' }),
    Response.json(claimed), Response.json({ status: 'conflict', state: active }, { status: 409 }), Response.json(active),
  ];
  const transport = new FetchSyncTransport(async (input, init) => { requests.push({ url: String(input), init }); return replies.shift()!; });
  assert.equal((await transport.capabilities(target, credentials)).maxRequestBytes, 8388608);
  assert.equal((await transport.claim(target, 'id/with space', sourceId, 'native', credentials)).version, '0');
  const unsigned = { protocolVersion: 2, projectionVersion: 1, sourceId, appSessionId: 'id/with space', version: '1', snapshotId, kind: 'delete', payload: null } as const;
  const envelope: Envelope = { ...unsigned, digest: digestEnvelope(unsigned) };
  assert.equal((await transport.put(target, envelope, credentials)).status, 'conflict');
  assert.equal((await transport.getState(target, 'id/with space', credentials))?.version, '9223372036854775807');
  assert.equal(requests[1].url, 'https://hub.example/api/v2/chat/sync/sessions/id%2Fwith%20space/claim');
  assert.deepEqual(JSON.parse(requests[1].init!.body as string), { sourceId, origin: 'native' });
  for (const request of requests) {
    assert.equal(new Headers(request.init?.headers).get('Authorization'), 'Bearer test-token');
    assert.equal(request.init?.redirect, 'error');
    assert.ok(request.init?.signal, 'network requests must have a timeout');
    assert.equal(request.url.includes('/v1/'), false);
  }
});

test('transport distinguishes absent state, authorization failure and malformed protocol replies', async () => {
  const replies = [new Response('', { status: 404 }), new Response('', { status: 401 }), Response.json({ success: true }),
    Response.json({ ...claimed, snapshotId }), Response.json({ ...active, version: 1 }),
    Response.json({ ...active, status: 'deleted', kind: 'replace' })];
  const transport = new FetchSyncTransport(async () => replies.shift()!);
  assert.equal(await transport.getState(target, 'app', credentials), null);
  await assert.rejects(transport.getState(target, 'app', credentials), (error: unknown) => error instanceof SyncHTTPError && error.status === 401);
  for (let i = 0; i < 4; i++) await assert.rejects(transport.getState(target, 'app', credentials), /state|version|identity/i);
});
