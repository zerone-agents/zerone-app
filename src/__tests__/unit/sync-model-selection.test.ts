import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, createSession, getDb, updateSessionModelSelectionId } from '../../lib/db';
import { setSetting } from '../../lib/db/settings';
import { resolveSyncConfig, syncOnce } from '../../lib/sync/sync-engine';
import type { Envelope } from '../../lib/sync/v2/protocol';
import { isSyncSchedulerRunning, startSyncScheduler, stopSyncScheduler, syncNow } from '../../lib/sync/sync-scheduler';

const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalFetch = globalThis.fetch;
const origin = 'https://console.example.com';
const user = { id: 'user', tenant_id: 'tenant' };
let tmpDir: string;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-sync-model-selection-'));
  process.env.ZERONE_DATA_DIR = tmpDir; closeDb();
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
});
afterEach(() => {
  stopSyncScheduler();
  closeDb(); fs.rmSync(tmpDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR; else process.env.ZERONE_DATA_DIR = originalDataDir;
  globalThis.fetch = originalFetch;
});

function authorize(id: string) {
  getDb().prepare('INSERT INTO cloud_sync_targets(target_key,server_identity,origin,tenant_id,user_id,enabled) VALUES (?,?,?,?,?,1)')
    .run('target', origin, origin, user.tenant_id, user.id);
  getDb().prepare("INSERT INTO cloud_sync_bindings(target_key,app_session_id) VALUES ('target',?)").run(id);
  return resolveSyncConfig('token', origin, user)!;
}

function serveSnapshots() {
  const snapshots: Envelope[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    assert.ok(url.includes('/api/v2/chat/sync/')); assert.equal(url.includes('/v1/'), false);
    if (url.endsWith('/capabilities')) return Response.json({ protocolVersions: [2], projectionVersions: [1], digestAlgorithm: 'sha256-jcs-rfc8785', maxRequestBytes: 8388608, tombstone: true, serverIdentity: origin });
    if (url.endsWith('/claim')) return Response.json({ sourceId: JSON.parse(String(init?.body)).sourceId, version: '0', status: 'claimed-empty' });
    if (init?.method === 'PUT') {
      const envelope = JSON.parse(String(init.body)) as Envelope; snapshots.push(envelope);
      return Response.json({ status: 'applied', state: { sourceId: envelope.sourceId, version: envelope.version, snapshotId: envelope.snapshotId, digest: envelope.digest, kind: envelope.kind, status: 'active' } });
    }
    return new Response('', { status: 404 });
  };
  return snapshots;
}

test('v2 pushes stable model selection ID from an explicitly bound SDK-native session', async () => {
  const session = createSession('Kimi K3 1M', 'kimi-k3', undefined, undefined, undefined, 'kimi-provider', undefined, undefined, undefined, 'kimi-k3-2');
  const config = authorize(session.id);
  const snapshots = serveSnapshots();
  assert.deepEqual(await syncOnce(config), { success: true, stopped: false });
  assert.equal(snapshots[0].payload?.session.model_selection_id, 'kimi-k3-2');
  assert.equal(snapshots[0].payload?.session.provider_id, 'kimi-provider');
  assert.deepEqual(snapshots[0].payload?.messages, []);
});

test('model alias changes are sent by version even when the old sync_last_at lies in the future', async () => {
  const session = createSession('Kimi K3'); const config = authorize(session.id); const snapshots = serveSnapshots();
  setSetting('sync_last_at', '2999-01-01 00:00:00');
  await syncOnce(config);
  updateSessionModelSelectionId(session.id, 'kimi-k3-2');
  await syncOnce(config);
  assert.deepEqual(snapshots.map(snapshot => snapshot.version), ['1', '2']);
  assert.equal(snapshots[1].payload?.session.model_selection_id, 'kimi-k3-2');
});

test('login credentials alone neither create a target nor select another account target', () => {
  assert.equal(resolveSyncConfig('token', origin, user), null);
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM cloud_sync_targets').pluck().get(), 0);
  authorize(createSession('private').id);
  assert.equal(resolveSyncConfig('token', origin, { ...user, id: 'other' }), null);
  getDb().exec('UPDATE cloud_sync_targets SET enabled=0');
  assert.equal(resolveSyncConfig('token', origin, user), null);
});

test('manual and scheduled ticks share one in-flight request', async () => {
  const config = authorize(createSession('single flight').id);
  const snapshots = serveSnapshots();
  const respond = globalThis.fetch;
  let release!: () => void; let entered!: () => void; let capabilities = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/capabilities')) { capabilities++; entered(); await gate; }
    return respond(input, init);
  };
  startSyncScheduler(config);
  await started;
  const first = syncNow(config); const second = syncNow(config);
  release(); await Promise.all([first, second]);
  assert.equal(capabilities, 1); assert.equal(snapshots.length, 1);
});

test('late unsupported result cannot stop a newer scheduler configuration', { timeout: 5000 }, async () => {
  const session = createSession('new account'); const config = authorize(session.id);
  getDb().prepare('INSERT INTO cloud_sync_targets(target_key,server_identity,origin,tenant_id,user_id,enabled) VALUES (?,?,?,?,?,1)')
    .run('second', origin, origin, user.tenant_id, 'second-user');
  getDb().prepare("INSERT INTO cloud_sync_bindings(target_key,app_session_id) VALUES ('second',?)").run(session.id);
  const next = resolveSyncConfig('new-token', origin, { ...user, id: 'second-user' })!;
  const snapshots = serveSnapshots(); const respond = globalThis.fetch;
  let release!: () => void; let entered!: () => void; let completed!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const finished = new Promise<void>(resolve => { completed = resolve; });
  globalThis.fetch = async (input, init) => {
    if (new Headers(init?.headers).get('Authorization') === 'Bearer token') { entered(); await gate; return new Response('', { status: 404 }); }
    const response = await respond(input, init);
    if (init?.method === 'PUT') completed();
    return response;
  };
  startSyncScheduler(config); await started;
  stopSyncScheduler(); startSyncScheduler(next); release();
  await finished; await syncNow(next);
  assert.equal(isSyncSchedulerRunning(), true); assert.equal(snapshots.length, 1);
});
