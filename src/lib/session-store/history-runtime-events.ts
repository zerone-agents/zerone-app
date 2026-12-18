import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Message } from '@/types';
import type { MessageIdentity } from './types';
import type { SessionRuntimeEvent } from './events';

type Group = { sources: MessageIdentity[] };
type GenerationRecord = {
  session_id: string; branch_id: string; record_id: string; message_id: string; role: string; kind: string;
  created_at: string; timestamp: string | null; tool_result_only: number;
};

function recordTime(record: GenerationRecord): string {
  const time = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : record.created_at;
}

function isUserTurn(record: GenerationRecord): boolean {
  return record.kind === 'message' && record.role === 'user' && !record.tool_result_only;
}

/** Bind UI-only failures to exact visible generation sources, never a nearby turn. */
export function groupRuntimeEvents<T extends Group>(
  db: Database.Database, appId: string, mainSessionId: string, groups: T[], timestamps: ReadonlyMap<string, string>, events: SessionRuntimeEvent[],
  branchRecords?: ReadonlyMap<string, unknown>,
): { inline: Map<T, Message[]>; standalone: Message[] } {
  const inline = new Map<T, Message[]>();
  const standalone: Message[] = [];
  const generations = new Map<string, { records: GenerationRecord[]; owner?: GenerationRecord }>();
  for (const event of events) {
    let target: T | undefined;
    if (event.kind === 'compact-failed' || branchRecords) {
      let generation = generations.get(event.generationId);
      if (!generation) {
        // A Task shares its parent's coordinator/generation, not its conversation.
        // Exclude child turns before computing manual-command and Steer boundaries.
        const rows = db.prepare(`SELECT g.session_id,g.branch_id,g.record_id,r.message_id,r.kind,r.created_at,
          json_extract(r.message_json,'$.timestamp') AS timestamp,
          CASE WHEN json_type(r.message_json,'$.content')='array'
            AND json_array_length(r.message_json,'$.content')>0 THEN
            NOT EXISTS (SELECT 1 FROM json_each(r.message_json,'$.content') block
              WHERE CASE WHEN block.type='object' THEN coalesce(json_extract(block.value,'$.type'),'') ELSE '' END <> 'tool_result')
            ELSE 0 END AS tool_result_only,
          json_extract(r.message_json,'$.role') AS role FROM sdk_generation_records g
          JOIN sdk_message_records r ON r.record_id=g.record_id
          JOIN sdk_branch_records b ON b.session_id=g.session_id AND b.branch_id=g.branch_id AND b.record_id=g.record_id
          WHERE g.app_session_id=? AND g.generation_id=? AND g.session_id=? ORDER BY g.ordinal`).all(appId, event.generationId, mainSessionId) as GenerationRecord[];
        // Terminal failures follow commit order, even when Steer timestamps differ.
        const owner = rows.findLast(isUserTurn);
        generation = { owner, records: rows.sort((a, b) => recordTime(a).localeCompare(recordTime(b))) };
        generations.set(event.generationId, generation);
      }
      const { records, owner } = generation;
      // Check immutable membership, not the branch ID: undo copies the retained
      // prefix to a new branch. Generation handoff has no current-branch filter.
      if (event.kind === 'error') {
        if (!owner || branchRecords?.has(owner.record_id)) standalone.push(event.message);
        continue;
      }
      const boundary = records.findLastIndex(record => isUserTurn(record) && recordTime(record) <= event.message.created_at);
      if (branchRecords && boundary >= 0 && !branchRecords.has(records[boundary].record_id)) continue;
      // Even a hidden manual command is a turn boundary, not automatic work.
      if (!records.some(record => record.message_id.startsWith('compact-command:'))) {
        // Consult the original generation, not only visible history: hiding or
        // rolling back a Steer turn must not reassign its failure to older work.
        const nextBoundary = records.findIndex((record, index) => index > boundary && isUserTurn(record));
        const turnRecords = records.slice(boundary + 1, nextBoundary < 0 ? undefined : nextBoundary);
        const candidates = groups.filter(group => group.sources.some(source => turnRecords.some(record =>
          record.kind === 'message' && record.role === 'assistant'
          // Rollback retains immutable records on a new branch of this same
          // session. Both the generation reference and visible branch must
          // contain the record, but their branch IDs need not be equal.
          && record.session_id === source.sessionId
          && record.record_id === source.recordId && record.message_id === source.messageId)));
        // A steering user message starts a new work interval even before its
        // first assistant output. Do not move that interval's failure backward.
        target = candidates.findLast(group => timestamps.get(group.sources[0].recordId)! <= event.message.created_at) ?? candidates[0];
      }
    }
    if (target) inline.set(target, [...(inline.get(target) ?? []), event.message]);
    else standalone.push(event.message);
  }
  return { inline, standalone };
}

export function runtimeEventGroupId(sources: Message['sources'], events: Message[]): string {
  return `group:${createHash('sha256').update(JSON.stringify([sources, events.flatMap(event => event.runtimeEventIds ?? [event.id])])).digest('hex')}`;
}

/** Add runtime blocks without adding fake SDK sources or changing fork/usage.
 * Parts retain the original SDK content type, including JSON-looking text. */
export function interleaveRuntimeEvents(
  message: Message, parts: { created_at: string; blocks: unknown[] }[], events: Message[],
): Message {
  if (!events.length) return message;
  const ordered = [
    ...parts.map((part, sourceIndex) => ({ ...part, sourceIndex })),
    ...events.map(event => ({
      created_at: event.created_at, blocks: JSON.parse(event.content) as unknown[], sourceIndex: undefined,
    })),
  ].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const sourceBlockOffsets: number[] = [];
  let offset = 0;
  for (const part of ordered) {
    if (part.sourceIndex !== undefined) sourceBlockOffsets[part.sourceIndex] = offset;
    offset += part.blocks.length;
  }
  const runtimeEventIds = events.flatMap(event => event.runtimeEventIds ?? [event.id]);
  return {
    ...message,
    id: runtimeEventGroupId(message.sources, events),
    content: JSON.stringify(ordered.flatMap(part => part.blocks)),
    runtimeEventIds,
    sourceBlockOffsets,
    created_at: ordered[0].created_at,
  };
}
