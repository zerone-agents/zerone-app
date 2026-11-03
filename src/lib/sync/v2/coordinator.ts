import type Database from 'better-sqlite3';
import { readCutoverState } from '../../session-store/cutover';
import { collectUnreferencedRecords } from '../../session-store/gc';
import { canonicalize, MAX_REQUEST_BYTES, type TargetKey } from './protocol';
import { freezeSnapshot, materializeSnapshot, type FrozenEnvelope } from './snapshot';
import { parseVersion, readSyncState } from './state';
import { acquireSenderLease, releaseSenderLease, SenderLeaseLost, withSenderLease, type SenderLease } from './sender-lease';
import { SyncHTTPError, type RemoteSyncState, type SyncCredentials, type SyncTransport } from './transport';
import { revokeSyncConsent } from './bindings';

type SessionStatus = 'acknowledged' | 'retry' | 'busy' | 'blocked' | 'conflict' | 'paused';
export interface SyncRunResult {
  status: 'ok' | 'paused' | 'not-ready' | 'unsupported' | 'unauthorized' | 'retry';
  sessions: { appSessionId: string; status: SessionStatus }[];
}
interface Delivery { failure_count: number; retry_after: number; problem: string | null }
class SyncConflict extends Error {}
class SnapshotPaused extends Error {}

function snapshotRow(db: Database.Database, id: string): FrozenEnvelope | undefined {
  return db.prepare(`SELECT snapshot_id AS snapshotId,target_key AS targetKey,app_session_id AS appSessionId,
    CAST(version AS TEXT) AS version,kind,digest,state FROM cloud_sync_outbox WHERE snapshot_id=?`).get(id) as FrozenEnvelope | undefined;
}

function setTargetProblem(db: Database.Database, key: string, problem: 'unsupported' | 'unauthorized' | 'network'): void {
  db.prepare(`INSERT INTO cloud_sync_target_diagnostics VALUES (?,?) ON CONFLICT(target_key) DO UPDATE SET problem=excluded.problem`).run(key, problem);
}

function pauseUnauthorized(db: Database.Database, key: string): void {
  setTargetProblem(db, key, 'unauthorized');
  revokeSyncConsent(db, key);
}

function recordFailure(db: Database.Database, lease: SenderLease, now: () => number, problem: 'network' | 'conflict' | 'oversize' | 'invalid-snapshot', version?: string): void {
  withSenderLease(db, lease, now, () => {
    if (version !== undefined && readSyncState(db, lease.appSessionId)?.version !== version) return;
    const previous = db.prepare('SELECT failure_count FROM cloud_sync_delivery WHERE target_key=? AND app_session_id=?').pluck()
      .get(lease.targetKey, lease.appSessionId) as number | undefined;
    const count = Math.min((previous ?? 0) + 1, 30);
    const retry = problem === 'network' ? now() + Math.min(300_000, 1000 * 2 ** Math.min(count - 1, 9)) : 0;
    db.prepare(`INSERT INTO cloud_sync_delivery VALUES (?,?,?,?,?) ON CONFLICT(target_key,app_session_id)
      DO UPDATE SET failure_count=excluded.failure_count,retry_after=excluded.retry_after,problem=excluded.problem`)
      .run(lease.targetKey, lease.appSessionId, count, retry, problem);
  });
}

function assertDispatchable(db: Database.Database, row: FrozenEnvelope): void {
  const current = snapshotRow(db, row.snapshotId);
  if (!current || !['pending', 'dispatched'].includes(current.state)) throw new SnapshotPaused();
  if (row.kind === 'replace' && (readSyncState(db, row.appSessionId)?.deleted || db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(row.appSessionId))) throw new SnapshotPaused();
}

/** Unknown source/version/identity is never evidence for local acknowledgement. */
function acknowledgeKnown(db: Database.Database, lease: SenderLease, now: () => number, sent: FrozenEnvelope, remote: RemoteSyncState): boolean {
  return withSenderLease(db, lease, now, () => {
    const source = readSyncState(db, lease.appSessionId);
    if (!source || remote.sourceId !== source.sourceId) throw new SyncConflict('Remote source changed');
    if (source.origin === 'native' && remote.status === 'claimed-legacy') throw new SyncConflict('Native source cannot replace claimed legacy history');
    if (remote.version === '0') return false;
    const known = remote.snapshotId ? snapshotRow(db, remote.snapshotId) : undefined;
    if (!known || known.targetKey !== lease.targetKey || known.appSessionId !== lease.appSessionId || known.version !== remote.version || known.digest !== remote.digest || known.kind !== remote.kind) throw new SyncConflict('Remote snapshot identity is unknown');
    if (parseVersion(known.version) < parseVersion(sent.version)) return false;
    if (known.state === 'cancelled' || snapshotRow(db, sent.snapshotId)?.state === 'cancelled') throw new SnapshotPaused();
    db.prepare(`INSERT INTO cloud_sync_ack(target_key,app_session_id,version,snapshot_id,digest,kind) VALUES (?,?,?,?,?,?)
      ON CONFLICT(target_key,app_session_id) DO UPDATE SET version=excluded.version,snapshot_id=excluded.snapshot_id,digest=excluded.digest,kind=excluded.kind
      WHERE excluded.version>cloud_sync_ack.version`).run(lease.targetKey, lease.appSessionId, BigInt(known.version), known.snapshotId, known.digest, known.kind);
    db.prepare(`DELETE FROM cloud_sync_outbox_records WHERE snapshot_id IN
      (SELECT snapshot_id FROM cloud_sync_outbox WHERE target_key=? AND app_session_id=? AND version<=?)`).run(lease.targetKey, lease.appSessionId, BigInt(known.version));
    db.prepare(`UPDATE cloud_sync_outbox SET state='acknowledged',frozen_json=NULL
      WHERE target_key=? AND app_session_id=? AND version<=? AND state!='cancelled'`).run(lease.targetKey, lease.appSessionId, BigInt(known.version));
    db.prepare('DELETE FROM cloud_sync_delivery WHERE target_key=? AND app_session_id=?').run(lease.targetKey, lease.appSessionId);
    collectUnreferencedRecords(db);
    return true;
  });
}

function pickSnapshot(db: Database.Database, target: TargetKey, lease: SenderLease, now: () => number): FrozenEnvelope | null {
  const dispatched = db.prepare(`SELECT snapshot_id FROM cloud_sync_outbox WHERE target_key=? AND app_session_id=? AND state='dispatched' ORDER BY version LIMIT 1`)
    .pluck().get(lease.targetKey, lease.appSessionId) as string | undefined;
  if (dispatched) {
    const old = snapshotRow(db, dispatched)!;
    const problem = db.prepare('SELECT problem FROM cloud_sync_delivery WHERE target_key=? AND app_session_id=?').pluck().get(lease.targetKey, lease.appSessionId);
    const current = readSyncState(db, lease.appSessionId)!;
    if (problem !== 'oversize' || parseVersion(current.version) <= parseVersion(old.version)) return old;
    // A newer full snapshot can supersede an unsendable unknown request. Keep
    // that old request and its pins until the higher identity is acknowledged.
  }
  const row = freezeSnapshot(db, target, lease.appSessionId, () => withSenderLease(db, lease, now, () => {}));
  if (row) withSenderLease(db, lease, now, () => {
    // Only envelopes never dispatched can be coalesced. Their identity remains.
    db.prepare(`DELETE FROM cloud_sync_outbox_records WHERE snapshot_id IN (SELECT snapshot_id FROM cloud_sync_outbox
      WHERE target_key=? AND app_session_id=? AND version<? AND state IN ('pending','blocked'))`).run(lease.targetKey, lease.appSessionId, BigInt(row.version));
    db.prepare(`UPDATE cloud_sync_outbox SET state='cancelled',frozen_json=NULL
      WHERE target_key=? AND app_session_id=? AND version<? AND state IN ('pending','blocked')`).run(lease.targetKey, lease.appSessionId, BigInt(row.version));
    collectUnreferencedRecords(db);
  });
  return row;
}

async function runSession(db: Database.Database, target: TargetKey, lease: SenderLease, transport: SyncTransport, credentials: SyncCredentials, maxBytes: number, now: () => number): Promise<SessionStatus> {
  const delivery = db.prepare('SELECT * FROM cloud_sync_delivery WHERE target_key=? AND app_session_id=?').get(lease.targetKey, lease.appSessionId) as Delivery | undefined;
  if (delivery?.problem === 'conflict') return 'conflict';
  if (delivery?.problem === 'invalid-snapshot' && !readSyncState(db, lease.appSessionId)?.deleted) return 'blocked';
  if (delivery && delivery.retry_after > now()) return 'retry';
  let row: FrozenEnvelope | null;
  let envelope;
  const version = readSyncState(db, lease.appSessionId)?.version;
  try {
    row = pickSnapshot(db, target, lease, now);
    if (!row) return 'paused';
    if (row.state === 'acknowledged') return 'acknowledged';
    if (row.state === 'cancelled') return 'paused';
    envelope = materializeSnapshot(db, row.snapshotId);
  } catch (error) {
    if (error instanceof SenderLeaseLost) throw error;
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    if (/^SQLITE_(BUSY|LOCKED|IOERR)(_|$)/.test(code)) {
      recordFailure(db, lease, now, 'network');
      return 'retry';
    }
    recordFailure(db, lease, now, 'invalid-snapshot', version);
    return 'blocked';
  }
  const oversized = Buffer.byteLength(canonicalize(envelope)) > maxBytes;
  const blockOversize = () => {
    withSenderLease(db, lease, now, () => db.prepare("UPDATE cloud_sync_outbox SET state='blocked' WHERE snapshot_id=? AND state='pending'").run(row.snapshotId));
    recordFailure(db, lease, now, 'oversize');
    return 'blocked' as const;
  };
  if (oversized && row.state !== 'dispatched') return blockOversize();
  if (row.state === 'blocked') {
    withSenderLease(db, lease, now, () => db.prepare("UPDATE cloud_sync_outbox SET state='pending' WHERE snapshot_id=? AND state='blocked'").run(row.snapshotId));
    row.state = 'pending';
  }
  const check = () => withSenderLease(db, lease, now, () => assertDispatchable(db, row));
  check();
  let remote = await transport.getState(target, lease.appSessionId, credentials);
  check();
  if (remote && acknowledgeKnown(db, lease, now, row, remote)) return 'acknowledged';
  // A previously dispatched request may already be accepted under an earlier
  // size limit. Query its identity before refusing a now-oversized retransmit.
  if (oversized) return blockOversize();
  if (!remote) {
    const origin = readSyncState(db, lease.appSessionId)?.origin;
    if (!origin || origin === 'pending') return 'paused';
    try { remote = await transport.claim(target, lease.appSessionId, envelope.sourceId, origin, credentials); }
    catch (error) {
      if (!(error instanceof SyncHTTPError) || error.status !== 409) throw error;
      check();
      remote = await transport.getState(target, lease.appSessionId, credentials);
      if (!remote) throw new SyncConflict('Claim conflict without known state');
    }
    check();
  }
  if (acknowledgeKnown(db, lease, now, row, remote)) return 'acknowledged';
  withSenderLease(db, lease, now, () => {
    assertDispatchable(db, row);
    db.prepare("UPDATE cloud_sync_outbox SET state='dispatched' WHERE snapshot_id=?").run(row.snapshotId);
  });
  const reply = await transport.put(target, envelope, credentials);
  withSenderLease(db, lease, now, () => {});
  if (reply.status === 'conflict') throw new SyncConflict('Hub rejected snapshot identity');
  if ((reply.status === 'applied' || reply.status === 'duplicate') && (reply.state.snapshotId !== envelope.snapshotId || reply.state.version !== envelope.version || reply.state.digest !== envelope.digest || reply.state.kind !== envelope.kind)) throw new SyncConflict('Reply does not match dispatched snapshot');
  if (!acknowledgeKnown(db, lease, now, row, reply.state)) throw new SyncConflict('Reply did not confirm this or a known newer snapshot');
  return 'acknowledged';
}

/** Credentials and target are captured per run; HTTP never holds a SQLite transaction. */
export async function syncTargetOnce(db: Database.Database, inputTarget: TargetKey, transport: SyncTransport, inputCredentials: SyncCredentials,
  options: { now?: () => number; leaseMs?: number } = {}): Promise<SyncRunResult> {
  const target = { ...inputTarget }, credentials = { ...inputCredentials };
  const now = options.now ?? Date.now;
  const result: SyncRunResult = { status: 'ok', sessions: [] };
  if (readCutoverState(db) !== 'active') return { ...result, status: 'not-ready' };
  const authorization = db.prepare('SELECT target_key AS key,CAST(consent_epoch AS TEXT) AS consentEpoch FROM cloud_sync_targets WHERE server_identity=? AND origin=? AND tenant_id=? AND user_id=? AND enabled=1')
    .get(target.serverIdentity, target.origin, target.tenantId, target.userId) as { key: string; consentEpoch: string } | undefined;
  if (!authorization || !credentials.token) return { ...result, status: 'paused' };
  const { key, consentEpoch } = authorization;
  const withAuthorization = (fn: () => void): boolean => db.transaction(() => {
    if (readCutoverState(db) !== 'active' || !db.prepare('SELECT 1 FROM cloud_sync_targets WHERE target_key=? AND consent_epoch=? AND enabled=1').get(key, BigInt(consentEpoch))) return false;
    fn(); return true;
  }).immediate();
  let maxBytes: number;
  try {
    const caps = await transport.capabilities(target, credentials);
    if (!caps.protocolVersions.includes(2) || !caps.projectionVersions.includes(1) || caps.digestAlgorithm !== 'sha256-jcs-rfc8785' || !caps.tombstone || (caps.serverIdentity || target.origin) !== target.serverIdentity) {
      const valid = withAuthorization(() => setTargetProblem(db, key, 'unsupported'));
      return { ...result, status: valid ? 'unsupported' : 'paused' };
    }
    maxBytes = Math.min(MAX_REQUEST_BYTES, caps.maxRequestBytes);
    if (!withAuthorization(() => { db.prepare('DELETE FROM cloud_sync_target_diagnostics WHERE target_key=?').run(key); })) return { ...result, status: 'paused' };
  } catch (error) {
    if (error instanceof SyncHTTPError && error.status === 401) {
      const valid = withAuthorization(() => pauseUnauthorized(db, key)); return { ...result, status: valid ? 'unauthorized' : 'paused' };
    }
    if (error instanceof SyncHTTPError && [404,405,501].includes(error.status)) {
      const valid = withAuthorization(() => setTargetProblem(db, key, 'unsupported')); return { ...result, status: valid ? 'unsupported' : 'paused' };
    }
    const valid = withAuthorization(() => setTargetProblem(db, key, 'network')); return { ...result, status: valid ? 'retry' : 'paused' };
  }
  const ids = db.prepare(`SELECT b.app_session_id FROM cloud_sync_bindings b JOIN cloud_sync_sessions s USING(app_session_id)
    LEFT JOIN cloud_sync_ack a ON a.target_key=b.target_key AND a.app_session_id=b.app_session_id
    WHERE b.target_key=? AND s.origin!='pending' AND (b.selected=1 OR s.deleted=1) AND (a.version IS NULL OR s.current_version>a.version
      OR EXISTS(SELECT 1 FROM cloud_sync_outbox o WHERE o.target_key=b.target_key AND o.app_session_id=b.app_session_id AND o.state='dispatched'))
    ORDER BY b.app_session_id`).pluck().all(key) as string[];
  for (const id of ids) {
    const lease = acquireSenderLease(db, key, id, now, options.leaseMs ?? 120_000, consentEpoch);
    if (!lease) { result.sessions.push({ appSessionId: id, status: 'busy' }); continue; }
    const wasDeleted = readSyncState(db, id)?.deleted;
    let status: SessionStatus;
    try { status = await runSession(db, target, lease, transport, credentials, maxBytes, now); }
    catch (error) {
      try {
        if (error instanceof SenderLeaseLost) status = !wasDeleted && readSyncState(db, id)?.deleted ? 'paused' : 'busy';
        else if (error instanceof SnapshotPaused) status = 'paused';
        else if (error instanceof SyncHTTPError && error.status === 401) {
          withSenderLease(db, lease, now, () => pauseUnauthorized(db, key));
          result.status = 'unauthorized'; status = 'paused';
        } else {
          const problem = error instanceof SyncConflict || error instanceof SyncHTTPError && [400,403,409].includes(error.status) ? 'conflict'
            : error instanceof SyncHTTPError && error.status === 413 ? 'oversize' : 'network';
          recordFailure(db, lease, now, problem);
          status = problem === 'conflict' ? 'conflict' : problem === 'oversize' ? 'blocked' : 'retry';
        }
      } catch (lost) { if (!(lost instanceof SenderLeaseLost)) throw lost; status = 'busy'; }
    } finally { releaseSenderLease(db, lease); }
    result.sessions.push({ appSessionId: id, status });
    if (result.status === 'unauthorized') break;
  }
  return result;
}
