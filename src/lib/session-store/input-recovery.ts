import type Database from 'better-sqlite3';
import type { Message } from '@/types';
import type { SessionRuntimeEvent } from './events';
import { readCronOwnedGenerationIds, stripCronSourcePrefixFromContent } from '../cron/source-tag-display';

interface RecoveredTurn {
  boundary: number;
  messages: Message[];
}

interface InputRow {
  generation_id: string;
  client_message_id: string;
  content: string | null;
  has_attachments: number;
  started_at: number;
  anchor_record_id: string | null;
  anchor_message_id: string | null;
}

type BranchRecords = ReadonlyMap<string, { message_id: string }>;

/** Local input is never an SDK source. Exports and memory only need the
 * branch filter for errors; don't load local input bodies for those callers. */
export function readRecoveredInputs(
  db: Database.Database, appId: string, branchRecords: BranchRecords, include = false,
) {
  const inputs = new Map<string, RecoveredTurn>();
  const discarded = new Set<string>();
  // Failed handoff has no generation records. The early checkpoint still
  // identifies the exact input whose error must disappear on rollback.
  const accepted = db.prepare(`SELECT r.generation_id, r.record_id FROM session_input_receipts r
    JOIN stream_generations g ON g.session_id=r.app_session_id AND g.generation_id=r.generation_id
    WHERE r.app_session_id=? AND g.interrupted_at IS NOT NULL`).all(appId) as { generation_id: string; record_id: string }[];
  for (const row of accepted) {
    if (!branchRecords.has(row.record_id)) discarded.add(row.generation_id);
  }
  const rows = db.prepare(`SELECT i.generation_id, i.client_message_id, i.anchor_record_id, i.has_attachments,
      a.message_id AS anchor_message_id, CASE WHEN ? THEN i.content END AS content, g.started_at
    FROM session_input_recovery i JOIN stream_generations g
      ON g.session_id=i.app_session_id AND g.generation_id=i.generation_id
    LEFT JOIN sdk_message_records a ON a.record_id=i.anchor_record_id
    WHERE i.app_session_id=? AND (g.interrupted_at IS NOT NULL OR g.commit_token IS NOT NULL)
    ORDER BY g.started_at, i.rowid`).all(Number(include), appId) as InputRow[];
  const ordinal = new Map<string, number>();
  if (!rows.length) return { inputs, discarded, ordinal };
  // Rollback retains the first version of the logical boundary, not necessarily
  // the revision that was effective at send time. Resolve old anchors on read too.
  for (const { message_id } of branchRecords.values()) {
    if (!ordinal.has(message_id)) ordinal.set(message_id, ordinal.size);
  }
  const cronGenerations = include
    ? readCronOwnedGenerationIds(db, appId, rows.filter(row => row.content !== null).map(row => row.generation_id))
    : new Set<string>();
  for (const row of rows) {
    const position = row.anchor_message_id === null ? undefined : ordinal.get(row.anchor_message_id);
    if (row.anchor_record_id !== null && position === undefined) {
      discarded.add(row.generation_id);
    } else if (row.content !== null) {
      inputs.set(row.generation_id, { boundary: position ?? -1, messages: [{
        id: 'recovery:' + row.generation_id, session_id: appId, role: 'user',
        content: cronGenerations.has(row.generation_id) ? stripCronSourcePrefixFromContent(row.content) : row.content,
        created_at: new Date(row.started_at).toISOString(),
        _recoveredInput: { clientMessageId: row.client_message_id, ...(row.has_attachments ? { hasAttachments: true } : {}) },
      }] });
    }
  }
  return { inputs, discarded, ordinal };
}

/** Client IDs are presentation metadata only; don't add them to exports or SDK history. */
export function attachInputReceipts(db: Database.Database, appId: string, messages: Message[]): void {
  const lookup = db.prepare('SELECT client_message_id FROM session_input_receipts WHERE app_session_id=? AND message_id=?').pluck();
  for (const message of messages) {
    if (message.role !== 'user' || !message.sdk_message_id) continue;
    const id = lookup.get(appId, message.sdk_message_id) as string | undefined;
    if (id) message._clientMessageId = id;
  }
}

/** For clock ties, keep an interrupted turn's events together, immediately
 * after the SDK prefix that existed when the user pressed Send. */
export function historyEventOrder(
  inputs: Map<string, RecoveredTurn>, events: SessionRuntimeEvent[], standalone: Message[],
) {
  const after = new Map<Message, number>();
  if (!inputs.size) return { messages: standalone, after };
  const owners = new Map(events.map(event => [event.message, event.generationId]));
  const messages = standalone.filter(message => {
    const turn = inputs.get(owners.get(message)!);
    if (!turn) return true;
    turn.messages.push(message);
    return false;
  });
  for (const { boundary, messages: turn } of inputs.values()) {
    for (const message of turn) {
      messages.push(message);
      after.set(message, boundary);
    }
  }
  return { messages, after };
}
