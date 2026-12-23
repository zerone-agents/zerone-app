import type Database from 'better-sqlite3';
import type { Message } from '@/types';
import type { SessionRuntimeEvent } from './events';

interface RecoveredTurn {
  anchor: string | null;
  messages: Message[];
}

interface InputRow {
  generation_id: string;
  client_message_id: string;
  content: string | null;
  has_attachments: number;
  started_at: number;
  anchor_record_id: string | null;
}

/** Local input is never an SDK source. Exports and memory only need the
 * branch filter for errors; don't load local input bodies for those callers. */
export function readRecoveredInputs(
  db: Database.Database, appId: string, branchRecords: ReadonlyMap<string, unknown>, include = false,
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
      CASE WHEN ? THEN i.content END AS content, g.started_at
    FROM session_input_recovery i JOIN stream_generations g
      ON g.session_id=i.app_session_id AND g.generation_id=i.generation_id
    WHERE i.app_session_id=? AND (g.interrupted_at IS NOT NULL OR g.commit_token IS NOT NULL)
    ORDER BY g.started_at, i.rowid`).all(Number(include), appId) as InputRow[];
  for (const row of rows) {
    // Undo creates a new branch containing precisely the retained prefix.
    // An error with no SDK user of its own follows the same boundary as its input.
    if (row.anchor_record_id && !branchRecords.has(row.anchor_record_id)) {
      discarded.add(row.generation_id);
    } else if (row.content !== null) {
      inputs.set(row.generation_id, { anchor: row.anchor_record_id, messages: [{
        id: 'recovery:' + row.generation_id, session_id: appId, role: 'user', content: row.content,
        created_at: new Date(row.started_at).toISOString(),
        _recoveredInput: { clientMessageId: row.client_message_id, ...(row.has_attachments ? { hasAttachments: true } : {}) },
      }] });
    }
  }
  return { inputs, discarded };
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
  branchRecords: ReadonlyMap<string, unknown>,
) {
  const ordinal = new Map<string, number>();
  const after = new Map<Message, number>();
  if (!inputs.size) return { messages: standalone, ordinal, after };
  for (const id of branchRecords.keys()) ordinal.set(id, ordinal.size);
  const owners = new Map(events.map(event => [event.message, event.generationId]));
  const messages = standalone.filter(message => {
    const turn = inputs.get(owners.get(message)!);
    if (!turn) return true;
    turn.messages.push(message);
    return false;
  });
  for (const { anchor, messages: turn } of inputs.values()) {
    const boundary = anchor ? ordinal.get(anchor)! : -1;
    for (const message of turn) {
      messages.push(message);
      after.set(message, boundary);
    }
  }
  return { messages, ordinal, after };
}
