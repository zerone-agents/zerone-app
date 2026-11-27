import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { withSyncChanges } from '../../lib/sync/v2/changes';
import { createSyncConfigurationService } from '../../lib/sync/v2/configuration';
import { getSyncStatus } from '../../lib/sync/v2/bindings';
import type { SyncTransport } from '../../lib/sync/v2/transport';

test('configuration previews do not authorize; account changes during capability lookup reject saves', async () => {
  const db = new Database(':memory:'); initDb(db); db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const target = { origin: 'https://hub.example', serverIdentity: 'hub', tenantId: 't', userId: 'u' };
  let account = target; let switchAccount = false;
  const transport: SyncTransport = {
    capabilities: async () => { if (switchAccount) account = { ...target, userId: 'other' }; return { protocolVersions: [2], projectionVersions: [1], digestAlgorithm: 'sha256-jcs-rfc8785', maxRequestBytes: 8388608, tombstone: true, serverIdentity: 'hub' }; },
    put: async () => { throw new Error('configuration must not upload'); }, claim: async () => { throw new Error('configuration must not claim'); }, getState: async () => null,
  };
  const service = createSyncConfigurationService(db, { account: () => account, context: async () => ({ target, credentials: { token: 'secret' } }), transport });
  try {
    withSyncChanges(db, changes => { db.exec("INSERT INTO chat_sessions(id) VALUES ('app')"); changes.create('app', 'native'); });
    const preview = await service.read();
    assert.equal(preview.availability, 'ready'); assert.equal(preview.sync?.enabled, false);
    assert.equal(JSON.stringify(preview).includes('secret'), false);
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_targets').pluck().get(), 0);
    switchAccount = true;
    await assert.rejects(service.configure({ target, consentEpoch: null, sessionIds: ['app'], includeFuture: true }), /sync_/);
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_targets').pluck().get(), 0);
    switchAccount = false; account = target;
    const saved = await service.configure({ target, consentEpoch: null, sessionIds: ['app'], includeFuture: true });
    assert.equal(getSyncStatus(db, target).enabled, true);
    service.pause(target); assert.equal(getSyncStatus(db, target).enabled, false);
    await assert.rejects(service.configure({ target, consentEpoch: saved.consentEpoch, sessionIds: ['app'], includeFuture: true }), /sync_consent_changed/);
    assert.equal(getSyncStatus(db, target).enabled, false);
  } finally { db.close(); }
});

test('configuration gates cutover and unsupported hubs while offline pause remains available', async () => {
  const db = new Database(':memory:'); initDb(db);
  const target = { origin: 'https://hub.example', serverIdentity: 'hub', tenantId: 't', userId: 'u' };
  let offline = false; let supported = true;
  const transport: SyncTransport = {
    capabilities: async () => {
      if (offline) throw new Error('offline');
      return { protocolVersions: supported ? [2] : [1], projectionVersions: [1], digestAlgorithm: 'sha256-jcs-rfc8785', maxRequestBytes: 8388608, tombstone: true, serverIdentity: 'hub' };
    },
    put: async () => { throw new Error('must not upload'); }, claim: async () => { throw new Error('must not claim'); }, getState: async () => null,
  };
  const service = createSyncConfigurationService(db, { account: () => target, context: async () => ({ target, credentials: { token: 'secret' } }), transport });
  const selection = { target, consentEpoch: null, sessionIds: [], includeFuture: true };
  try {
    await assert.rejects(service.configure(selection), /sync_local_not_ready/);
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_targets').pluck().get(), 0);
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    supported = false;
    assert.equal((await service.read()).availability, 'unsupported');
    await assert.rejects(service.configure(selection), /sync_unavailable/);
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_targets').pluck().get(), 0);
    supported = true;
    await service.configure(selection);
    offline = true;
    const unavailable = await service.read();
    assert.equal(unavailable.availability, 'unavailable');
    assert.deepEqual(unavailable.target, target);
    assert.equal(unavailable.sync?.enabled, true);
    service.pause(target);
    assert.equal(getSyncStatus(db, target).enabled, false);
    assert.notEqual((await service.read()).consentEpoch, unavailable.consentEpoch);
  } finally { db.close(); }
});
