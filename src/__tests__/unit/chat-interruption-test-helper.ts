import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';
import { createProvider, createSession, getDb, StreamGenerationStore } from '@/lib/db';
import { createAppSessionRuntime } from '@/lib/session-store/runtime';
import { appendSessionMessage } from '@/lib/session-store/operations';

/** Real durable parent generation (sealed control, receipts, effective branch). */
export async function makeInterruptionParent(messages: NormalizedMessageParam[] = []) {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({
    name: 'interruption-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only',
    base_url: 'https://interruption-test.invalid/v1',
  });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('Interruption parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=? WHERE id=?').run(provider.id, 'test-model', id);
  const generationId = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(id, generationId, Date.now(), {
    clientMessageId: 'temp-' + crypto.randomUUID(), content: '原始指令A',
  }, { originKind: 'interactive' });
  const runtime = await createAppSessionRuntime(id, generationId);
  const sdkSessionId = runtime.agentOptions.sessionId!;
  const binding = { appSessionId: id, sessionId: sdkSessionId, rootSessionId: sdkSessionId };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'user', content: '原始指令A' }, true));
    for (const message of messages) {
      await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding, message, true));
    }
  } finally {
    await runtime.close();
  }
  return { db, id, generationId };
}

export function markInterrupted(db: Database.Database, id: string, generationId: string): void {
  db.prepare(`UPDATE stream_generations SET interrupted_at=?, business_outcome='interrupted', continuable=1
    WHERE session_id=? AND generation_id=?`).run(Date.now(), id, generationId);
}

/**
 * Reproduce a zero-dispatch child C left behind by a failed auto-resume
 * dispatch CAS: unsealed, interrupted, no SDK records/producers/journal, and a
 * claim row carrying the given status (rejected vs uncertain vs claimed).
 */
export function attachUnstartedChild(
  db: Database.Database,
  sessionId: string,
  parentGenerationId: string,
  opts: { status: 'rejected' | 'uncertain' | 'claimed'; rejectReason?: string | null },
): string {
  const parent = db.prepare('SELECT * FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(sessionId, parentGenerationId) as Record<string, unknown>;
  const childGenerationId = crypto.randomUUID();
  const now = Date.now();
  db.prepare(`INSERT INTO stream_generations
    (session_id, generation_id, state, started_at, origin_kind, stop_intent, business_outcome, continuable,
     interrupted_at, chain_id, auto_continue_used, task_seq, input_version, last_activity_at,
     bound_provider_id, bound_model, bound_model_selection_id, bound_cwd, bound_agent_id)
    VALUES (?, ?, 'running', ?, 'continuation', 'none', 'interrupted', 0, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      sessionId, childGenerationId, Number(parent.started_at) + 10_000, now,
      (parent.chain_id as string) || parentGenerationId, Number(parent.task_seq ?? 1), Number(parent.input_version ?? 0), now,
      parent.bound_provider_id ?? null, parent.bound_model ?? null, parent.bound_model_selection_id ?? null,
      parent.bound_cwd ?? null, parent.bound_agent_id ?? null,
    );
  const ownerReceipt = db.prepare('SELECT client_message_id FROM session_input_receipts WHERE app_session_id=? AND generation_id=? LIMIT 1')
    .get(sessionId, parentGenerationId) as { client_message_id: string } | undefined;
  db.prepare(`INSERT INTO session_continue_claims
    (session_id, parent_generation_id, chain_id, owner_prompt_id, reason, from_version,
     armed_at, expires_at, status, child_generation_id, reject_reason, dispatch_attempts, updated_at)
    VALUES (?, ?, ?, ?, 'graceful_restart', '2.5.1', ?, ?, ?, ?, ?, 0, ?)`)
    .run(
      sessionId, parentGenerationId, (parent.chain_id as string) || parentGenerationId, ownerReceipt?.client_message_id ?? null,
      now - 100, now + 60_000, opts.status, childGenerationId,
      opts.rejectReason === undefined ? 'dispatch_failed' : opts.rejectReason, now,
    );
  return childGenerationId;
}
