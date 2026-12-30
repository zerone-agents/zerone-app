import { withSessionWrite } from '../session-store/origins';
import { recordSessionError } from '../session-store/events';
import { computeProviderBindingDigest, computeAgentBindingDigest } from '../continuation-config';
import { isRuntimeOwnerDead } from './runtime-owner';
import { getCurrentAccountKey } from './users';
import { isShutdownBlocked, shutdownInProgressError } from '../shutdown-gate';
import { hasCronSourceGenerationColumn } from '../session-store/cron-source-annotations';
import { bindUnboundPendingSteersInTransaction, getPendingSteerInTransaction, recordQueueItemDeliveredInTransaction } from './pending-steers';
import type Database from 'better-sqlite3';
import { realpathSync } from 'node:fs';
import type { GenerationDescriptor, PersistedProof, StreamGenerationInventory, StreamReconciledAck } from '../live-stream/protocol';

export interface ChatInput {
  clientMessageId: string;
  content: string;
  hasAttachments?: boolean;
}

export type GenerationOriginKind = 'interactive' | 'cron' | 'bridge' | 'compact' | 'continuation';

export interface GenerationRegistrationMetadata {
  originKind?: GenerationOriginKind;
  chainId?: string;
  boundProviderId?: string | null;
  boundModel?: string | null;
  boundModelSelectionId?: string | null;
  boundCwd?: string | null;
  boundAgentId?: string | null;
  boundProviderDigest?: string | null;
  boundAgentDigest?: string | null;
  boundSkillDigest?: string | null;
  boundBranchId?: string | null;
  /** Chat preparation row checked atomically with G insertion/registration. */
  preparationId?: string;
  /** Atomically binds this generation to one claimed Cron execution/claim epoch. */
  cronExecution?: { executionId: string; claimEpoch: number };
  /** Stable queued item delivered by this ordinary input; cleared in the same transaction. */
  queueItemId?: string;
  /** Session model/provider/title updates committed only with accepted registration. */
  sessionUpdates?: {
    model?: string;
    providerName?: string;
    providerId?: string;
    title?: string;
  };
}

interface GenerationRow {
  session_id: string;
  generation_id: string;
  state: GenerationDescriptor['state'] | 'reconciled';
  started_at: number;
  terminal_seq: number | null;
  commit_token: string | null;
  committed_through_seq: number | null;
  reconciled_at: number | null;
  interrupted_at: number | null;
  recovered_input_id?: string | null;
  origin_kind?: string | null;
  stop_intent?: string;
  business_outcome?: string;
  continuable?: number;
  chain_id?: string | null;
  bound_provider_id?: string | null;
  bound_model?: string | null;
  bound_model_selection_id?: string | null;
  bound_cwd?: string | null;
  bound_agent_id?: string | null;
  bound_provider_digest?: string | null;
  bound_agent_digest?: string | null;
  bound_branch_id?: string | null;
  stream_end_evidence?: 'completed' | 'failed' | 'interrupted' | null;
}

function identifier(value: string): void {
  if (typeof value !== 'string' || !value.length) throw new Error('Invalid stream identifier');
}
function sequence(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid stream sequence');
}

type InventoryListener = (inventory: StreamGenerationInventory) => void;
interface InventoryBus {
  listeners: Map<string, Set<InventoryListener>>;
  pending: StreamGenerationInventory[];
  publishing: boolean;
}
interface InventoryBuses {
  memory: WeakMap<Database.Database, InventoryBus>;
  files: Map<string, InventoryBus>;
  paths: WeakMap<Database.Database, string>;
}
// Next instrumentation and route bundles can evaluate this module independently
// and open distinct handles for the same SQLite file. Neither module nor handle
// identity is a valid boundary for process-local lifecycle delivery.
const globalState = globalThis as typeof globalThis & { __zeroneInventoryBusesV1?: InventoryBuses };
const inventoryBuses = globalState.__zeroneInventoryBusesV1 ??= {
  memory: new WeakMap(), files: new Map(), paths: new WeakMap(),
};

/** Durable authority. All callbacks run synchronously on the supplied database connection. */
export class StreamGenerationStore {
  constructor(private readonly db: Database.Database) {}

  private fileKey(): string | undefined {
    if (this.db.memory || !this.db.name) return undefined;
    let key = inventoryBuses.paths.get(this.db);
    if (!key) { key = realpathSync(this.db.name); inventoryBuses.paths.set(this.db, key); }
    return key;
  }

  private bus(): InventoryBus {
    const key = this.fileKey();
    let bus = key ? inventoryBuses.files.get(key) : inventoryBuses.memory.get(this.db);
    if (!bus) {
      bus = { listeners: new Map(), pending: [], publishing: false };
      if (key) inventoryBuses.files.set(key, bus); else inventoryBuses.memory.set(this.db, bus);
    }
    return bus;
  }

  private releaseBus(bus: InventoryBus): void {
    if (bus.listeners.size || bus.publishing || bus.pending.length) return;
    const key = this.fileKey();
    if (key && inventoryBuses.files.get(key) === bus) inventoryBuses.files.delete(key);
  }

  /** Notifications are process-local; reconnect inventory reads remain database-authoritative. */
  subscribeInventory(sessionId: string, listener: InventoryListener): () => void {
    const bus = this.bus();
    let listeners = bus.listeners.get(sessionId);
    if (!listeners) bus.listeners.set(sessionId, listeners = new Set());
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && bus.listeners.get(sessionId) === listeners) bus.listeners.delete(sessionId);
      this.releaseBus(bus);
    };
  }

  private mutate<T>(sessionId: string, mutation: () => T): T {
    // Nested commits cannot safely publish until an unknown outer transaction commits.
    if (this.db.inTransaction) throw new Error('Generation mutation requires an outermost transaction');
    const { result, inventory } = withSessionWrite(this.db, () => {
      const before = this.listGenerationInventory(sessionId).inventoryRevision;
      const result = mutation();
      const after = this.listGenerationInventory(sessionId);
      return { result, inventory: after.inventoryRevision > before ? after : null };
    });
    if (inventory) {
      const bus = this.bus();
      bus.pending.push(inventory);
      if (!bus.publishing) {
        bus.publishing = true;
        try {
          while (bus.pending.length) {
            const next = bus.pending.shift()!;
            for (const listener of [...(bus.listeners.get(next.sessionId) ?? [])]) {
              try { listener(structuredClone(next)); } catch {
                // A failed transport subscriber cannot undo a committed lifecycle transition.
              }
            }
          }
        } finally { bus.publishing = false; this.releaseBus(bus); }
      }
    }
    return result;
  }

  private row(sessionId: string, generationId: string): GenerationRow | undefined {
    return this.db.prepare('SELECT * FROM stream_generations WHERE session_id = ? AND generation_id = ?')
      .get(sessionId, generationId) as GenerationRow | undefined;
  }

  private advance(sessionId: string): void {
    const result = this.db.prepare('UPDATE stream_session_revisions SET revision = revision + 1 WHERE session_id = ? AND revision < ?')
      .run(sessionId, Number.MAX_SAFE_INTEGER);
    if (result.changes !== 1) throw new Error('Missing or exhausted inventory revision');
  }

  private recordActivity(sessionId: string, occurredAt: number): void {
    // Preserve milliseconds for concurrent conversations and never move the
    // activity clock backwards when recovering older work or after clock skew.
    const timestamp = new Date(occurredAt).toISOString().replace('T', ' ').replace('Z', '');
    withSessionWrite(this.db, () => {
      this.db.prepare('UPDATE chat_sessions SET updated_at=? WHERE id=? AND julianday(updated_at)<julianday(?)')
        .run(timestamp, sessionId, timestamp);
    });
  }

  /** Run continuation metadata writes under the same outermost transaction + inventory publication. */
  mutateMetadata<T>(sessionId: string, mutation: () => T): T {
    return this.mutate(sessionId, mutation);
  }

  registerStreamGeneration(sessionId: string, generationId: string, startedAt: number, input?: ChatInput, metadata?: GenerationRegistrationMetadata): void {
    identifier(sessionId); identifier(generationId); sequence(startedAt);
    this.mutate(sessionId, () => {
      // Point-of-effect shutdown gate: blocks late requests that passed the
      // HTTP entry check before shutdown began (e.g. awaiting skill/context).
      if (isShutdownBlocked()) {
        throw shutdownInProgressError();
      }
      if (metadata?.preparationId) {
        // Serialized with recordUserStopIntent's preparation-stop transaction:
        // either stop wins before this insert (rejected here), or G exists when
        // stop runs and becomes the explicit user_cancel target.
        const prep = this.db.prepare(`SELECT stop_requested_at FROM session_continue_preparations
          WHERE session_id=? AND preparation_id=?`).get(sessionId, metadata.preparationId) as
          { stop_requested_at: number | null } | undefined;
        if (!prep || prep.stop_requested_at !== null) {
          throw Object.assign(new Error('Chat send was stopped before start'), { code: 'CHAT_STOPPED_BEFORE_START' });
        }
      }
      const existing = this.row(sessionId, generationId);
      if (existing) {
        if (existing.started_at !== startedAt) throw new Error('Generation identity conflict');
        return;
      }
      const cronBinding = metadata?.cronExecution;
      let cronSourceAttributed = false;
      if (cronBinding) {
        // Re-check trusted account identity atomically with G insertion so an
        // account switch during async preparation cannot register a Cron run.
        const acct = this.db.prepare(`SELECT t.owner_account_id AS ownerAccountId
          FROM cron_executions e JOIN cron_tasks t ON t.id = e.cron_task_id WHERE e.id = ?`)
          .get(cronBinding.executionId) as { ownerAccountId: string | null } | undefined;
        const currentAccountKey = getCurrentAccountKey();
        if (!acct || !acct.ownerAccountId || !currentAccountKey || acct.ownerAccountId !== currentAccountKey) {
          throw Object.assign(new Error('Owning account is no longer active for this Cron claim'), { code: 'CRON_ACCOUNT_CHANGED' });
        }
        const bound = this.db.prepare(`UPDATE cron_executions SET generation_id = ?
          WHERE id = ? AND session_id = ? AND claim_epoch = ? AND window_state = 'claimed'
            AND status NOT IN ('succeeded','failed','skipped','interrupted','timeout')`)
          .run(generationId, cronBinding.executionId, sessionId, cronBinding.claimEpoch);
        if (bound.changes !== 1) {
          throw Object.assign(new Error('Cron execution claim is no longer active'), { code: 'CRON_CLAIM_REVOKED' });
        }
        cronSourceAttributed = true;
      }
      // A queued item with a durable steer row must be delivered exactly once.
      // Ordinary FIFO items have no row and start normally. Already-delivered
      // or withdrawn items must never start a second generation or execute
      // their content late; this check shares the registration transaction.
      const queuedSteer = metadata?.queueItemId
        ? getPendingSteerInTransaction(this.db, sessionId, metadata.queueItemId)
        : undefined;
      if (queuedSteer?.state === 'delivered') {
        throw Object.assign(new Error('Queued message was already delivered'), {
          code: 'STEER_ALREADY_DELIVERED',
          queueItemId: metadata?.queueItemId,
          deliveredGenerationId: queuedSteer.delivered_generation_id,
        });
      }
      if (queuedSteer?.state === 'withdrawn') {
        throw Object.assign(new Error('Queued message was withdrawn before delivery'), {
          code: 'STEER_WITHDRAWN',
          queueItemId: metadata?.queueItemId,
        });
      }
      this.db.prepare('INSERT OR IGNORE INTO stream_session_revisions(session_id, revision) VALUES (?, 0)').run(sessionId);
      const session = this.db.prepare(`SELECT provider_id, model, model_selection_id, sdk_cwd, working_directory,
          workspace_directory, agent_id FROM chat_sessions WHERE id=?`).get(sessionId) as {
          provider_id?: string; model?: string; model_selection_id?: string; sdk_cwd?: string;
          working_directory?: string; workspace_directory?: string; agent_id?: string;
        } | undefined;
      const sessionCwd = session ? (session.sdk_cwd || session.working_directory || session.workspace_directory || '') : '';
      const boundProviderId = metadata?.boundProviderId !== undefined ? metadata.boundProviderId : (session?.provider_id || null);
      const boundModel = metadata?.boundModel !== undefined ? metadata.boundModel : (session?.model || null);
      const boundModelSelectionId = metadata?.boundModelSelectionId !== undefined
        ? metadata.boundModelSelectionId : (session?.model_selection_id || null);
      const boundCwd = metadata?.boundCwd !== undefined ? metadata.boundCwd : (sessionCwd || null);
      const boundAgentId = metadata?.boundAgentId !== undefined ? metadata.boundAgentId : (session?.agent_id || null);
      const boundProviderDigest = metadata?.boundProviderDigest !== undefined
        ? metadata.boundProviderDigest
        : computeProviderBindingDigest(this.db, boundProviderId);
      const boundAgentDigest = metadata?.boundAgentDigest !== undefined
        ? metadata.boundAgentDigest
        : computeAgentBindingDigest(this.db, boundAgentId);
      const currentBranchId = this.db.prepare(`SELECT s.current_branch_id FROM chat_sessions c
        JOIN sdk_sessions s ON s.session_id=c.sdk_session_id WHERE c.id=?`).pluck().get(sessionId) as string | null | undefined;
      const boundBranchId = metadata?.boundBranchId !== undefined
        ? metadata.boundBranchId
        : (currentBranchId ?? null);
      // Re-verify the frozen resolution snapshot at registration: if config
      // changed between resolving the outbound request and this write, fail
      // closed instead of registering a mismatched digest.
      if (metadata?.boundProviderDigest !== undefined && boundProviderId) {
        const current = computeProviderBindingDigest(this.db, boundProviderId);
        if (!boundProviderDigest || current !== boundProviderDigest) {
          throw Object.assign(new Error('Provider configuration changed between resolve and registration'), {
            code: 'BOUND_PROVIDER_CONFIG_CHANGED',
          });
        }
      }
      if (metadata?.boundAgentDigest !== undefined && boundAgentId) {
        const current = computeAgentBindingDigest(this.db, boundAgentId);
        if (!boundAgentDigest || current !== boundAgentDigest) {
          throw Object.assign(new Error('Expert configuration changed between resolve and registration'), {
            code: 'BOUND_AGENT_CONFIG_CHANGED',
          });
        }
      }
      const sessionUpdates = metadata?.sessionUpdates;
      if (sessionUpdates?.model !== undefined) {
        this.db.prepare('UPDATE chat_sessions SET model=? WHERE id=?').run(sessionUpdates.model, sessionId);
      }
      if (sessionUpdates?.providerName !== undefined) {
        this.db.prepare('UPDATE chat_sessions SET provider_name=? WHERE id=?').run(sessionUpdates.providerName, sessionId);
      }
      if (sessionUpdates?.providerId !== undefined) {
        this.db.prepare('UPDATE chat_sessions SET provider_id=? WHERE id=?').run(sessionUpdates.providerId, sessionId);
      }
      if (sessionUpdates?.title !== undefined) {
        this.db.prepare('UPDATE chat_sessions SET title=? WHERE id=?').run(sessionUpdates.title, sessionId);
      }
      this.db.prepare(`INSERT INTO stream_generations(session_id, generation_id, state, started_at, origin_kind, chain_id,
          last_activity_at, bound_provider_id, bound_model, bound_model_selection_id, bound_cwd, bound_agent_id,
          bound_provider_digest, bound_agent_digest, bound_skill_digest, bound_branch_id)
        VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(sessionId, generationId, startedAt, metadata?.originKind ?? null, metadata?.chainId ?? generationId, startedAt,
          boundProviderId, boundModel, boundModelSelectionId, boundCwd, boundAgentId,
          boundProviderDigest, boundAgentDigest, metadata?.boundSkillDigest ?? null, boundBranchId);
      if (cronSourceAttributed && hasCronSourceGenerationColumn(this.db)) {
        this.db.prepare('UPDATE stream_generations SET cron_source_attributed=1 WHERE session_id=? AND generation_id=?')
          .run(sessionId, generationId);
      }
      if (input) {
        // Keep the input and its send boundary atomically, before the SDK starts.
        this.db.prepare(`INSERT INTO session_input_recovery
          (app_session_id, generation_id, client_message_id, content, has_attachments, anchor_record_id)
          VALUES (?, ?, ?, ?, ?, (SELECT b.record_id FROM chat_sessions c
            JOIN sdk_sessions s ON s.session_id=c.sdk_session_id
            JOIN sdk_branch_effective b ON b.session_id=s.session_id AND b.branch_id=s.current_branch_id
            WHERE c.id=? ORDER BY b.ordinal DESC LIMIT 1))`)
          .run(sessionId, generationId, input.clientMessageId, input.content, Number(!!input.hasAttachments), sessionId);
      }
      this.db.prepare('UPDATE stream_session_revisions SET active_generation_id = ? WHERE session_id = ?').run(generationId, sessionId);
      // Delivery/clear and preparation-time binding share this registration
      // transaction. Ordinary FIFO items (no steer row yet) also get a durable
      // delivered record so cancellation after start reports delivered instead
      // of writing a false withdrawn tombstone. If recording fails, the
      // generation row, settings, active pointer, and stream all roll back.
      if (metadata?.queueItemId) {
        const delivered = recordQueueItemDeliveredInTransaction(this.db, sessionId, metadata.queueItemId, generationId, startedAt);
        if (!delivered) {
          throw Object.assign(new Error('Queued message could not be delivered atomically'), {
            code: 'STEER_DELIVERY_FAILED',
          });
        }
      }
      bindUnboundPendingSteersInTransaction(this.db, sessionId, generationId, startedAt);
      this.recordActivity(sessionId, startedAt);
      this.advance(sessionId);
    });
  }

  /**
   * Persist interruption/completion evidence BEFORE any terminal transition.
   * Deliberately does not advance inventory revision: it is evidence, not a
   * lifecycle state change, and must survive a crash at markGenerationTerminal.
   */
  recordStreamEndEvidence(sessionId: string, generationId: string, evidence: 'completed' | 'failed' | 'interrupted'): void {
    identifier(sessionId); identifier(generationId);
    if (!['completed', 'failed', 'interrupted'].includes(evidence)) throw new Error('Invalid stream end evidence');
    withSessionWrite(this.db, () => {
      this.db.prepare('UPDATE stream_generations SET stream_end_evidence=COALESCE(stream_end_evidence, ?) WHERE session_id=? AND generation_id=? AND commit_token IS NULL')
        .run(evidence, sessionId, generationId);
    });
  }

  markGenerationTerminal(sessionId: string, generationId: string, terminalSeq: number): void {
    sequence(terminalSeq);
    this.mutate(sessionId, () => {
      const row = this.row(sessionId, generationId);
      if (!row) throw new Error('Unknown generation');
      if (row.interrupted_at !== null) throw new Error('Interrupted generation cannot become terminal');
      if (row.terminal_seq !== null) {
        if (row.terminal_seq !== terminalSeq) throw new Error('Conflicting terminal sequence');
        return;
      }
      const terminalAt = Date.now();
      this.db.prepare("UPDATE stream_generations SET state = 'terminal-awaiting-persist', terminal_seq = ?, terminal_at = ? WHERE session_id = ? AND generation_id = ?")
        .run(terminalSeq, terminalAt, sessionId, generationId);
      this.recordActivity(sessionId, terminalAt);
      this.advance(sessionId);
    });
  }

  commitGenerationMessages(proof: PersistedProof, writeMessages: (db: Database.Database) => string[], outcome: 'completed' | 'failed' = 'completed'): void {
    identifier(proof.commitToken); sequence(proof.committedThroughSeq);
    this.mutate(proof.sessionId, () => {
      const row = this.row(proof.sessionId, proof.generationId);
      if (!row || row.terminal_seq !== proof.committedThroughSeq) throw new Error('Proof does not match terminal sequence');
      if (row.interrupted_at !== null) throw new Error('Interrupted generation cannot be committed');
      if (row.commit_token !== null) {
        if (row.commit_token !== proof.commitToken) throw new Error('Conflicting commit token');
        return;
      }
      const messageIds = writeMessages(this.db);
      if (!Array.isArray(messageIds)) throw new Error('Message writer must return message IDs synchronously');
      messageIds.forEach((messageId, ordinal) => {
        identifier(messageId);
        if (!this.db.prepare('SELECT 1 FROM messages WHERE id = ? AND session_id = ?').get(messageId, proof.sessionId)) {
          throw new Error('Generation message is missing or belongs to another session');
        }
        this.db.prepare('INSERT INTO stream_generation_messages(session_id, generation_id, message_id, ordinal) VALUES (?, ?, ?, ?)')
          .run(proof.sessionId, proof.generationId, messageId, ordinal);
      });
      this.db.prepare(`UPDATE stream_generations SET state = 'persisted-awaiting-reconciliation', commit_token = ?, committed_through_seq = ?,
        business_outcome = CASE WHEN ? = 'failed' THEN 'failed' WHEN stop_intent = 'user_cancel' THEN 'interrupted' ELSE 'completed' END,
        continuable = 0
        WHERE session_id = ? AND generation_id = ?`)
        .run(proof.commitToken, proof.committedThroughSeq, outcome, proof.sessionId, proof.generationId);
      this.advance(proof.sessionId);
    });
  }

  /** The stream factory threw before POST could accept the input. */
  discardRejectedInput(sessionId: string, generationId: string): void {
    withSessionWrite(this.db, () => {
      this.db.prepare('DELETE FROM session_input_recovery WHERE app_session_id=? AND generation_id=?')
        .run(sessionId, generationId);
    });
  }

  /** A failed handoff is not a persistence proof. Only close this collector's own turn. */
  interruptUncommittedInput(sessionId: string, generationId: string): void {
    this.mutate(sessionId, () => {
      const result = this.db.prepare(`UPDATE stream_generations SET interrupted_at=?,
          business_outcome = CASE WHEN business_outcome = 'completed' THEN business_outcome ELSE 'interrupted' END,
          continuable = CASE WHEN stop_intent = 'none' AND business_outcome != 'completed'
            AND origin_kind IN ('interactive', 'continuation') AND auto_continue_used = 0 THEN 1 ELSE 0 END
        WHERE session_id=? AND generation_id=? AND commit_token IS NULL AND interrupted_at IS NULL
          AND (
            (state = 'terminal-awaiting-persist' AND COALESCE(origin_kind,'') != 'continuation')
            OR (state = 'running' AND terminal_seq IS NULL
              AND NOT EXISTS (SELECT 1 FROM session_continue_claims cc
                WHERE cc.session_id=stream_generations.session_id AND cc.child_generation_id=stream_generations.generation_id
                  AND cc.status='dispatched'))
          )
          AND (EXISTS (SELECT 1 FROM session_input_recovery WHERE app_session_id=? AND generation_id=?)
            OR EXISTS (SELECT 1 FROM session_input_receipts WHERE app_session_id=? AND generation_id=?)
            OR stream_generations.origin_kind = 'continuation')`)
        .run(Date.now(), sessionId, generationId, sessionId, generationId, sessionId, generationId);
      if (result.changes) this.advance(sessionId);
    });
  }

  /** Mark every generation whose live producer vanished before durable commit. */
  commitGenerationReferences(
    proof: PersistedProof,
    finalize: (db: Database.Database) => void,
    outcome: 'completed' | 'failed' | 'interrupted' = 'completed',
  ): void {
    identifier(proof.commitToken); sequence(proof.committedThroughSeq);
    this.mutate(proof.sessionId, () => {
      const row = this.row(proof.sessionId, proof.generationId);
      if (!row || row.terminal_seq !== proof.committedThroughSeq) throw new Error('Proof does not match terminal sequence');
      if (row.interrupted_at !== null) throw new Error('Interrupted generation cannot be committed');
      if (row.commit_token !== null) {
        if (row.commit_token !== proof.commitToken) throw new Error('Conflicting commit token');
        return;
      }
      finalize(this.db);
      this.db.prepare(`UPDATE stream_generations SET state='persisted-awaiting-reconciliation',commit_token=?,committed_through_seq=?,
        business_outcome = CASE WHEN ? = 'failed' THEN 'failed' WHEN ? = 'interrupted' OR stop_intent = 'user_cancel' THEN 'interrupted' ELSE 'completed' END,
        continuable = 0
        WHERE session_id=? AND generation_id=?`)
        .run(proof.commitToken,proof.committedThroughSeq,outcome,outcome,proof.sessionId,proof.generationId);
      this.advance(proof.sessionId);
    });
  }

  /** Mark every generation whose live producer vanished before durable commit. */
  interruptUncommittedGenerations(
    interruptedAt: number,
    staleOnly = false,
    options: { preserveTerminal?: boolean; protectSameProcessClaims?: boolean } = {},
  ): number {
    sequence(interruptedAt);
    const filter = staleOnly ? ` AND NOT EXISTS (SELECT 1 FROM session_runtime_locks l WHERE l.session_id=stream_generations.session_id AND l.expires_at>?)
      AND NOT EXISTS (SELECT 1 FROM sdk_session_bindings b JOIN sdk_root_leases l ON l.root_session_id=b.root_session_id WHERE b.app_session_id=stream_generations.session_id AND l.expires_at_ms>?)` : '';
    const params = staleOnly ? [new Date(interruptedAt).toISOString().replace('T',' ').split('.')[0], interruptedAt] : [];
    const states = options.preserveTerminal ? "('running')" : "('running', 'terminal-awaiting-persist')";
    const sessions = this.db.prepare(`SELECT DISTINCT session_id FROM stream_generations WHERE interrupted_at IS NULL AND commit_token IS NULL AND state IN ${states}` + filter)
      .all(...params) as { session_id: string }[];
    let changed = 0;
    for (const { session_id: sessionId } of sessions) {
      changed += this.mutate(sessionId, () => {
        // A live, unexpired claim legitimately waiting for a valid pending
        // approval is not an orphaned pre-start child. Only stale claim expiry
        // or process death may interrupt it.
        const protectedIds = new Set<string>();
        if (staleOnly) {
          // Protect unexpired pre-start claims whose owning PROCESS is still
          // alive, regardless of which process opens SQLite or whether approval
          // was already granted. Only a provably dead owner (ESRCH) is reclaimed.
          const candidates = this.db.prepare(`SELECT cc.child_generation_id AS id, cc.owner AS owner
            FROM session_continue_claims cc
            JOIN stream_generations g ON g.session_id=cc.session_id AND g.generation_id=cc.child_generation_id
            WHERE cc.session_id=? AND cc.status='claimed' AND cc.expires_at>?
              AND g.interrupted_at IS NULL AND g.commit_token IS NULL AND g.state='running'`)
            .all(sessionId, interruptedAt) as Array<{ id: string; owner: string | null }>;
          for (const row of candidates) {
            if (!row.owner || !isRuntimeOwnerDead(row.owner)) protectedIds.add(row.id);
          }
        }
        const protectSql = protectedIds.size
          ? ` AND generation_id NOT IN (${[...protectedIds].map(() => '?').join(',')})`
          : '';
        const interrupted = this.db.prepare(`UPDATE stream_generations SET interrupted_at = ?,
            business_outcome = CASE WHEN business_outcome = 'completed' THEN business_outcome ELSE 'interrupted' END,
            continuable = CASE WHEN stop_intent = 'none' AND business_outcome != 'completed'
              AND origin_kind IN ('interactive', 'continuation') AND auto_continue_used = 0 THEN 1 ELSE 0 END
          WHERE session_id = ? AND interrupted_at IS NULL AND commit_token IS NULL
            AND state IN ${states}${filter}${protectSql}
          RETURNING generation_id`).pluck().all(interruptedAt, sessionId, ...params, ...protectedIds) as string[];
        // A checkpointed input is recovered through history, not a restart signal.
        // Record the missing failure before publishing inventory; the generation's
        // stable error ID preserves a more specific error written by the collector.
        const receipt = this.db.prepare('SELECT 1 FROM session_input_receipts WHERE app_session_id=? AND generation_id=?');
        for (const generationId of interrupted) {
          if (receipt.get(sessionId, generationId)) {
            recordSessionError(this.db, sessionId, generationId, JSON.stringify({ errorCode: 'chat.error.responseInterrupted' }));
          }
        }
        if (interrupted.length) this.advance(sessionId);
        return interrupted.length;
      });
    }
    return changed;
  }

  readPersistedGeneration(sessionId: string, generationId: string): {
    proof: PersistedProof; messageIds: string[]; reconciledAt: number | null;
  } | null {
    return this.db.transaction(() => {
      const row = this.row(sessionId, generationId);
      if (!row || row.commit_token === null || row.committed_through_seq === null) return null;
      const sdk = this.db.prepare('SELECT 1 FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?').get(sessionId,generationId);
      const messages = sdk
        ? this.db.prepare('SELECT record_id AS message_id FROM sdk_generation_records WHERE app_session_id=? AND generation_id=? ORDER BY ordinal').all(sessionId,generationId) as {message_id:string}[]
        : this.db.prepare('SELECT message_id FROM stream_generation_messages WHERE session_id = ? AND generation_id = ? ORDER BY ordinal').all(sessionId, generationId) as {message_id:string}[];
      return {
        proof: { sessionId, generationId, committedThroughSeq: row.committed_through_seq, commitToken: row.commit_token },
        messageIds: messages.map(message => message.message_id), reconciledAt: row.reconciled_at,
      };
    })();
  }

  reconcileGeneration(sessionId: string, generationId: string, commitToken: string): StreamReconciledAck {
    return this.mutate(sessionId, (): StreamReconciledAck => {
      const row = this.row(sessionId, generationId);
      if (!row || row.commit_token === null || row.commit_token !== commitToken) throw new Error('Invalid reconciliation token');
      const reconciledAt = row.reconciled_at ?? Date.now();
      if (row.reconciled_at === null) {
        this.db.prepare("UPDATE stream_generations SET state = 'reconciled', reconciled_at = ? WHERE session_id = ? AND generation_id = ?")
          .run(reconciledAt, sessionId, generationId);
        this.db.prepare('UPDATE stream_session_revisions SET active_generation_id = NULL WHERE session_id = ? AND active_generation_id = ?')
          .run(sessionId, generationId);
        this.advance(sessionId);
      }
      return { type: 'stream.reconciled-ack', sessionId, generationId, commitToken, reconciledAt };
    });
  }

  listGenerationInventory(sessionId: string): StreamGenerationInventory {
    return this.db.transaction((): StreamGenerationInventory => {
      const version = this.db.prepare('SELECT revision, active_generation_id FROM stream_session_revisions WHERE session_id = ?')
        .get(sessionId) as { revision: number; active_generation_id: string | null } | undefined;
      const rows = this.db.prepare(`SELECT g.*, coalesce(i.client_message_id, r.client_message_id) AS recovered_input_id FROM stream_generations g
        LEFT JOIN session_input_recovery i ON g.interrupted_at IS NOT NULL AND i.app_session_id=g.session_id AND i.generation_id=g.generation_id
        LEFT JOIN session_input_receipts r ON g.interrupted_at IS NOT NULL AND r.app_session_id=g.session_id AND r.generation_id=g.generation_id
        WHERE g.session_id = ? AND g.state != 'reconciled' ORDER BY g.started_at, g.generation_id`)
        .all(sessionId) as GenerationRow[];
      const descriptor = (row: GenerationRow): GenerationDescriptor => ({
        generationId: row.generation_id, state: row.interrupted_at === null ? row.state as GenerationDescriptor['state'] : 'interrupted',
        startedAt: row.started_at, headSeq: row.terminal_seq,
        ...(row.interrupted_at === null ? {} : { interruptedAt: row.interrupted_at }),
        ...(row.recovered_input_id ? { recoveredInputId: row.recovered_input_id } : {}),
        persistedProof: row.commit_token !== null && row.committed_through_seq !== null
          ? { committedThroughSeq: row.committed_through_seq, commitToken: row.commit_token } : null,
      });
      const active = rows.find(row => row.generation_id === version?.active_generation_id);
      return {
        type: 'stream.generation-inventory', sessionId, inventoryRevision: version?.revision ?? 0,
        activeGeneration: active ? descriptor(active) : null,
        unreconciledGenerations: rows.filter(row => row !== active).map(descriptor),
      };
    })();
  }
}
