import type Database from 'better-sqlite3';
import type { SyncConfig } from '../sync-engine';
import { readCutoverState } from '../../session-store/cutover';
import { configureSync, findTargetKey, getSyncStatus, pauseTarget, type SyncStatus } from './bindings';
import type { TargetKey } from './protocol';
import { SyncHTTPError, type SyncTransport } from './transport';

export interface SyncConfiguration {
  availability: 'ready' | 'signed-out' | 'unsupported' | 'unavailable';
  localReady: boolean;
  target: TargetKey | null;
  sync: SyncStatus | null;
  consentEpoch: string | null;
}
export interface SyncSelection { target: TargetKey; consentEpoch: string | null; sessionIds: string[]; includeFuture: boolean }
type Account = Pick<TargetKey, 'origin' | 'tenantId' | 'userId'>;
function sameAccount(target: Account, current: Account | null): boolean {
  return !!current && target.origin === current.origin && target.tenantId === current.tenantId && target.userId === current.userId;
}
function sameTarget(a: TargetKey, b: TargetKey): boolean { return sameAccount(a, b) && a.serverIdentity === b.serverIdentity; }

/** Called only in the authenticated desktop host. No credentials cross IPC. */
export function createSyncConfigurationService(db: Database.Database, dependencies: {
  context(): Promise<SyncConfig | null>;
  account(): Account | null;
  transport: SyncTransport;
}) {
  const epoch = (target: TargetKey): string | null => {
    const key = findTargetKey(db, target);
    return key ? db.prepare('SELECT CAST(consent_epoch AS TEXT) FROM cloud_sync_targets WHERE target_key=?').pluck().get(key) as string : null;
  };
  async function read(): Promise<SyncConfiguration> {
    const base = { localReady: readCutoverState(db) === 'active', target: null, sync: null, consentEpoch: null };
    const context = await dependencies.context();
    if (!context || !sameAccount(context.target, dependencies.account())) return { ...base, availability: 'signed-out' };
    let target = context.target;
    try {
      const caps = await dependencies.transport.capabilities(target, context.credentials);
      if (!sameAccount(target, dependencies.account())) return { ...base, availability: 'signed-out' };
      target = { ...target, serverIdentity: caps.serverIdentity || target.origin };
      const compatible = caps.protocolVersions.includes(2) && caps.projectionVersions.includes(1)
        && caps.digestAlgorithm === 'sha256-jcs-rfc8785' && caps.tombstone;
      return { ...base, target, consentEpoch: epoch(target), sync: getSyncStatus(db, target), availability: compatible ? 'ready' : 'unsupported' };
    } catch (error) {
      if (!sameAccount(target, dependencies.account())) return { ...base, availability: 'signed-out' };
      const saved = db.prepare(`SELECT server_identity AS serverIdentity,origin,tenant_id AS tenantId,user_id AS userId
        FROM cloud_sync_targets WHERE origin=? AND tenant_id=? AND user_id=? ORDER BY enabled DESC LIMIT 1`)
        .get(target.origin, target.tenantId, target.userId) as TargetKey | undefined;
      return { ...base, target: saved ?? null, consentEpoch: saved ? epoch(saved) : null, sync: saved ? getSyncStatus(db, saved) : null,
        availability: error instanceof SyncHTTPError && [404,405,501].includes(error.status) ? 'unsupported' : 'unavailable' };
    }
  }
  return {
    read,
    async configure(selection: SyncSelection): Promise<SyncConfiguration> {
      if (!selection || !selection.target || !sameAccount(selection.target, dependencies.account())) throw new Error('sync_account_changed');
      const current = await read();
      if (current.availability !== 'ready' || !current.target) throw new Error('sync_unavailable');
      if (!current.localReady) throw new Error('sync_local_not_ready');
      if (!sameTarget(selection.target, current.target) || !sameAccount(current.target, dependencies.account())) throw new Error('sync_account_changed');
      return db.transaction(() => {
        if (epoch(current.target!) !== selection.consentEpoch) throw new Error('sync_consent_changed');
        if (readCutoverState(db) !== 'active') throw new Error('sync_local_not_ready');
        configureSync(db, current.target!, selection);
        return { ...current, consentEpoch: epoch(current.target!), sync: getSyncStatus(db, current.target!) };
      }).immediate();
    },
    pause(target: TargetKey): void {
      if (!target || !sameAccount(target, dependencies.account())) throw new Error('sync_account_changed');
      pauseTarget(db, target);
    },
  };
}
