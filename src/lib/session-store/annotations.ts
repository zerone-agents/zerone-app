import type { TokenUsage } from '@/types';
import type Database from 'better-sqlite3';
import type { MessageIdentity } from './types';
import { withSyncChanges } from '../sync/v2/changes';

export interface MessageAnnotation {
  feedback?: 'positive' | 'negative' | null;
  durationMs?: number;
  hidden?: boolean;
  tokenUsage?: TokenUsage;
  inlineCompact?: boolean;
}

export function assertMessageIdentity(db: Database.Database, appSessionId: string, identity: MessageIdentity): void {
  const match = db.prepare(`SELECT 1 FROM sdk_sessions s JOIN sdk_message_records r ON r.record_id=? AND r.message_id=?
    WHERE s.session_id=? AND s.app_scope_id=? AND s.deleted_at IS NULL
    AND (EXISTS (SELECT 1 FROM sdk_branch_records b WHERE b.session_id=s.session_id AND b.branch_id=? AND b.record_id=r.record_id)
      OR EXISTS (SELECT 1 FROM sdk_context_segments c WHERE c.session_id=s.session_id AND c.branch_id=? AND c.summary_record_id=r.record_id))`)
    .get(identity.recordId, identity.messageId, identity.sessionId, appSessionId, identity.branchId, identity.branchId);
  if (!match) throw new Error('message identity does not belong to this scope and branch');
}

function validate(attributes: MessageAnnotation): void {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes) || Object.keys(attributes).some(key => !['feedback','durationMs','hidden','tokenUsage','inlineCompact'].includes(key))) throw new Error('unsupported annotation attribute');
  if (attributes.feedback !== undefined && !['positive','negative',null].includes(attributes.feedback)) throw new Error('invalid feedback attribute');
  if (attributes.durationMs !== undefined && (!Number.isFinite(attributes.durationMs) || attributes.durationMs < 0)) throw new Error('invalid duration attribute');
  if (attributes.hidden !== undefined && typeof attributes.hidden !== 'boolean') throw new Error('invalid hidden attribute');
  if (attributes.inlineCompact !== undefined && typeof attributes.inlineCompact !== 'boolean') throw new Error('invalid inline compact attribute');
}

export function readAnnotation(db: Database.Database, appSessionId: string, identity: MessageIdentity, blockId = ''): MessageAnnotation | undefined {
  return db.transaction(() => {
    assertMessageIdentity(db,appSessionId,identity);
    const json = db.prepare('SELECT attributes_json FROM message_annotations WHERE session_id=? AND branch_id=? AND message_id=? AND record_id=? AND block_id=?')
      .pluck().get(identity.sessionId,identity.branchId,identity.messageId,identity.recordId,blockId) as string | undefined;
    return json ? JSON.parse(json) as MessageAnnotation : undefined;
  })();
}

export function writeAnnotation(db: Database.Database, appSessionId: string, identity: MessageIdentity, attributes: MessageAnnotation, blockId = ''): void {
  validate(attributes);
  withSyncChanges(db, changes => {
    assertMessageIdentity(db,appSessionId,identity);
    if (blockId !== '') {
      const json = db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?').pluck().get(identity.recordId) as string;
      const { content } = JSON.parse(json) as { content: unknown };
      if (!/^(0|[1-9][0-9]*)$/.test(blockId) || !Array.isArray(content) || Number(blockId) >= content.length) throw new Error('invalid block identity');
    }
    const previous = readAnnotation(db,appSessionId,identity,blockId);
    const next = { ...previous, ...attributes };
    if (JSON.stringify(next) === JSON.stringify(previous ?? {})) return;
    db.prepare('INSERT INTO message_annotations VALUES (?,?,?,?,?,?) ON CONFLICT(session_id,branch_id,message_id,record_id,block_id) DO UPDATE SET attributes_json=excluded.attributes_json')
      .run(identity.sessionId,identity.branchId,identity.messageId,identity.recordId,blockId,JSON.stringify(next));
    if (db.prepare('SELECT 1 FROM chat_sessions WHERE id=? AND sdk_session_id=?').get(appSessionId,identity.sessionId)) {
      changes.touch(appSessionId);
    }
  });
}
