import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { readState, requireRecord } from '../../session-store/reads';
import { readAnnotation, type MessageAnnotation } from '../../session-store/annotations';
import { projectRecordSnapshot } from '../../session-store/app-history';
import { foldEffectiveHistory } from '../../session-store/history';
import { readInlineCompactRecordIds } from '../../session-store/history-compaction';
import { toConsoleSyncContent } from '../content-transformer';
import { readSyncState } from './state';
import { canonicalize, digestEnvelope, MAX_REQUEST_BYTES, parseEnvelope, type Envelope, type SyncSessionPayload, type TargetKey } from './protocol';

export interface FrozenEnvelope {
  snapshotId: string;
  targetKey: string;
  appSessionId: string;
  version: string;
  digest: string;
  kind: 'replace' | 'delete';
  state: 'pending' | 'dispatched' | 'blocked' | 'acknowledged' | 'cancelled';
}
interface FrozenProjection {
  sourceId: string;
  session: SyncSessionPayload | null;
  sessionId: string;
  branchId: string;
  records: { recordId: string; createdAt: string; annotation?: MessageAnnotation; summary: boolean; inlineCompact?: boolean }[];
}
interface StoredSnapshot extends FrozenEnvelope { frozenJSON: string | null; projectionVersion: number }

function readSnapshot(db: Database.Database, id: string): StoredSnapshot | undefined {
  return db.prepare(`SELECT snapshot_id AS snapshotId,target_key AS targetKey,app_session_id AS appSessionId,
    CAST(version AS TEXT) AS version,digest,kind,state,frozen_json AS frozenJSON,projection_version AS projectionVersion
    FROM cloud_sync_outbox WHERE snapshot_id=?`).get(id) as StoredSnapshot | undefined;
}

function identity(row: FrozenEnvelope): FrozenEnvelope {
  const { snapshotId, targetKey, appSessionId, version, digest, kind, state } = row;
  return { snapshotId, targetKey, appSessionId, version, digest, kind, state };
}

/** Version 1 must remain available while any version 1 outbox is unresolved. */
function projectV1(db: Database.Database, row: FrozenEnvelope, frozen: FrozenProjection): Envelope {
  const records = frozen.records.map(ref => ({ ...requireRecord(db, frozen.sessionId, ref.recordId), createdAt: ref.createdAt }));
  const messages = projectRecordSnapshot(row.appSessionId, frozen.sessionId, frozen.branchId, records,
    new Map(frozen.records.map(ref => [ref.recordId, ref.annotation])),
    new Set(frozen.records.filter(ref => ref.summary).map(ref => ref.recordId)),
    // Older outboxes lack this field and must retain their original standalone
    // summaries: retrying cannot adopt today's grouping and change the digest.
    new Set(frozen.records.filter(ref => ref.inlineCompact).map(ref => ref.recordId)));
  const unsigned: Omit<Envelope, 'digest'> = {
    protocolVersion: 2, projectionVersion: 1, sourceId: frozen.sourceId, appSessionId: row.appSessionId,
    version: row.version, snapshotId: row.snapshotId, kind: row.kind,
    payload: frozen.session ? { session: frozen.session, messages: messages.map((message, ordinal) => ({
      id: message.id, role: message.role, content: toConsoleSyncContent(message.content), created_at: message.created_at,
      hidden: false, token_usage: message.token_usage ? JSON.stringify(message.token_usage) : '', feedback: message.feedback ?? '', ordinal,
    })) } : null,
  };
  return { ...unsigned, digest: digestEnvelope(unsigned) };
}

function capture(db: Database.Database, id: string, sourceId: string, deleted: boolean): FrozenProjection {
  if (deleted) return { sourceId, session: null, sessionId: '', branchId: '', records: [] };
  const session = db.prepare(`SELECT id,title,created_at,updated_at,model,model_selection_id,system_prompt,status,mode,
    provider_id,agent_id,permission_profile,hidden,'' AS extra_directories,is_user_bound,sdk_session_id FROM chat_sessions WHERE id=?`).get(id) as
    (Omit<SyncSessionPayload, 'hidden' | 'is_user_bound'> & { hidden: number; is_user_bound: number; sdk_session_id: string }) | undefined;
  if (!session) throw new Error('Sync session metadata is missing');
  const { sdk_session_id: sid, ...metadata } = session;
  const state = sid ? readState(db, sid) : null;
  const branch = state?.branches.find(value => value.branchId === state.currentBranchId);
  const frozen: FrozenProjection = {
    sourceId, session: { ...metadata, hidden: !!metadata.hidden, is_user_bound: !!metadata.is_user_bound },
    sessionId: sid, branchId: branch?.branchId ?? '', records: [],
  };
  if (!branch) return frozen;
  const inlineCompacts = readInlineCompactRecordIds(db, sid, branch.branchId);
  const log = branch.records.map(rid => requireRecord(db, sid, rid));
  for (const record of foldEffectiveHistory(log, branch.effective)) {
    frozen.records.push({ recordId: record.recordId, createdAt: record.createdAt,
      annotation: readAnnotation(db, id, { sessionId: sid, branchId: branch.branchId, messageId: record.messageId, recordId: record.recordId }),
      summary: !!db.prepare('SELECT 1 FROM sdk_summary_records WHERE record_id=?').get(record.recordId),
      ...(inlineCompacts.has(record.recordId) ? { inlineCompact: true } : {}),
    });
  }
  return frozen;
}

/** One immediate transaction captures metadata, SDK versions, annotations and pins. */
export function freezeSnapshot(db: Database.Database, target: TargetKey, id: string, assertAuthorized?: () => void): FrozenEnvelope | null {
  if (db.inTransaction) throw new Error('Snapshot freezing requires its own transaction');
  return db.transaction(() => {
    assertAuthorized?.();
    const targetKey = db.prepare(`SELECT t.target_key FROM cloud_sync_targets t JOIN cloud_sync_bindings b USING(target_key)
      JOIN cloud_sync_sessions s USING(app_session_id)
      WHERE t.server_identity=? AND t.origin=? AND t.tenant_id=? AND t.user_id=? AND t.enabled=1 AND b.app_session_id=? AND (b.selected=1 OR s.deleted=1)`)
      .pluck().get(target.serverIdentity, target.origin, target.tenantId, target.userId, id) as string | undefined;
    const state = readSyncState(db, id);
    if (!targetKey || !state || state.origin === 'pending') return null;
    if (!state.deleted && db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(id)) return null;
    const existing = db.prepare('SELECT snapshot_id FROM cloud_sync_outbox WHERE target_key=? AND app_session_id=? AND version=?')
      .pluck().get(targetKey, id, BigInt(state.version)) as string | undefined;
    if (existing) return identity(readSnapshot(db, existing)!);
    const frozen = capture(db, id, state.sourceId, state.deleted);
    const row: FrozenEnvelope = { snapshotId: randomUUID(), targetKey, appSessionId: id, version: state.version,
      digest: '', kind: state.deleted ? 'delete' : 'replace', state: 'pending' };
    const envelope = projectV1(db, row, frozen);
    const wire = canonicalize(envelope);
    parseEnvelope(wire);
    row.digest = envelope.digest;
    if (Buffer.byteLength(wire) > MAX_REQUEST_BYTES) row.state = 'blocked';
    db.prepare(`INSERT INTO cloud_sync_outbox(snapshot_id,target_key,app_session_id,version,kind,digest,projection_version,frozen_json,state)
      VALUES (?,?,?,?,?,?,1,?,?)`).run(row.snapshotId, targetKey, id, BigInt(row.version), row.kind, row.digest, JSON.stringify(frozen), row.state);
    const pin = db.prepare('INSERT INTO cloud_sync_outbox_records(snapshot_id,ordinal,record_id) VALUES (?,?,?)');
    frozen.records.forEach((ref, ordinal) => pin.run(row.snapshotId, ordinal, ref.recordId));
    return row;
  }).immediate();
}

export function materializeSnapshot(db: Database.Database, snapshotId: string): Envelope {
  return db.transaction(() => {
    const row = readSnapshot(db, snapshotId);
    if (!row || !row.frozenJSON || row.state === 'cancelled' || row.state === 'acknowledged') throw new Error('Snapshot is no longer materializable');
    if (row.projectionVersion !== 1) throw new Error('Unsupported frozen projection version');
    const envelope = projectV1(db, row, JSON.parse(row.frozenJSON) as FrozenProjection);
    if (envelope.digest !== row.digest) throw new Error('Frozen snapshot digest mismatch');
    return envelope;
  })();
}
