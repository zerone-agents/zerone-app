import type Database from 'better-sqlite3';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';
import { readSessionOrigin } from './session-store/origins';
import { getProvider } from './provider-service';
import { resolveProvider, resolveForAgentRuntime } from './provider-resolver';
import { isExistingDirectory } from './working-directory';
import { getAgentConfig } from './db/agents';
import type { ApiProvider } from '@/types';
import { computeProviderBindingDigestForProvider, computeAgentBindingDigest } from './continuation-config';
import { inspectGenerationTranscript } from './session-store/generation';

export interface ContinueGenerationRow {
  session_id: string;
  generation_id: string;
  state: string;
  started_at: number;
  terminal_seq: number | null;
  terminal_at: number | null;
  commit_token: string | null;
  committed_through_seq: number | null;
  reconciled_at: number | null;
  interrupted_at: number | null;
  origin_kind: string | null;
  stop_intent: string;
  business_outcome: string;
  continuable: number;
  chain_id: string | null;
  auto_continue_used: number;
  task_seq: number | null;
  input_version: number;
  bound_provider_id: string | null;
  bound_model: string | null;
  bound_model_selection_id: string | null;
  bound_cwd: string | null;
  bound_agent_id: string | null;
  bound_provider_digest: string | null;
  bound_agent_digest: string | null;
  bound_skill_digest?: string | null;
  bound_branch_id: string | null;
  holder_lock_id: string | null;
  pending_steer?: number;
}

export interface OwnerPromptProof {
  ownerPromptId: string;
  recordId: string;
  messageId: string;
}

export function readGenerationRow(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): ContinueGenerationRow | undefined {
  return db.prepare('SELECT * FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(sessionId, generationId) as ContinueGenerationRow | undefined;
}

export function getLatestGenerationId(db: Database.Database, sessionId: string): string | undefined {
  return db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC, rowid DESC LIMIT 1')
    .pluck().get(sessionId) as string | undefined;
}

export function readCurrentSdkBranchId(db: Database.Database, sessionId: string): string | null {
  const branchId = db.prepare(`SELECT s.current_branch_id FROM chat_sessions c
    JOIN sdk_sessions s ON s.session_id = c.sdk_session_id WHERE c.id=?`).pluck().get(sessionId) as string | null | undefined;
  return branchId ?? null;
}

/**
 * The original trusted-input branch must still be the SDK effective branch.
 * Rollback creates a new branch even when ancestor A remains reachable.
 */
export function isGenerationBranchStillCurrent(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): boolean {
  const row = readGenerationRow(db, sessionId, generationId);
  if (!row) return false;
  if (!row.bound_branch_id) return true;
  return readCurrentSdkBranchId(db, sessionId) === row.bound_branch_id;
}

export function hasGenerationFailureEvent(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): boolean {
  const restartMarker = JSON.stringify({ errorCode: 'chat.error.responseInterrupted' });
  return !!db.prepare(`SELECT 1 FROM session_runtime_events
    WHERE app_session_id=? AND generation_id=? AND kind='error'
      AND content != ? LIMIT 1`).get(sessionId, generationId, restartMarker);
}

/**
 * A clean interruption is a real accepted input with zero assistant answer,
 * no failure/cancel/blocking tool evidence, and no unresolved tail writes. It
 * may be resumed manually exactly once even after durable handoff or when the
 * end-evidence/terminal write was lost.
 */
export function isCleanInterruptedManualResume(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): boolean {
  const row = readGenerationRow(db, sessionId, generationId);
  if (!row) return false;
  if (row.stop_intent === 'user_cancel' || row.business_outcome === 'completed'
    || row.business_outcome === 'failed') return false;
  const transcript = inspectGenerationTranscript(db, { appSessionId: sessionId, generationId });
  if (!(transcript.hasInterruptionEvidence || row.interrupted_at !== null
    || row.terminal_seq !== null || row.commit_token !== null)) return false;
  if (transcript.hasAssistantText || transcript.hasFinalAnswer) return false;
  if (transcript.hasFailureEvidence || transcript.blockingToolCode) return false;
  if (hasGenerationFailureEvent(db, sessionId, generationId)) return false;
  return true;
}

/**
 * Resolve the original accepted user-input receipt on the current effective
 * branch. Display history and session_input_recovery are deliberately not
 * proof of acceptance. Continuation generations inherit their owner prompt id
 * from the claim row that created them.
 */
export function resolveOwnerPromptProof(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): OwnerPromptProof | null {
  const effectiveReceipt = (where: string, params: unknown[]): OwnerPromptProof | null => {
    const row = db.prepare(`
      SELECT r.client_message_id AS ownerPromptId, r.record_id AS recordId, r.message_id AS messageId
      FROM session_input_receipts r
      JOIN chat_sessions c ON c.id = r.app_session_id
      JOIN sdk_sessions s ON s.session_id = c.sdk_session_id
      JOIN sdk_branch_effective e ON e.session_id = s.session_id
        AND e.branch_id = s.current_branch_id AND e.record_id = r.record_id
      JOIN sdk_message_records m ON m.record_id = r.record_id
      WHERE r.app_session_id = ? AND r.${where} = ?
        AND m.kind = 'message'
        AND json_extract(m.message_json, '$.role') = 'user'
      LIMIT 1`).get(...params as [string, string]) as OwnerPromptProof | undefined;
    return row ?? null;
  };

  const direct = effectiveReceipt('generation_id', [sessionId, generationId]);
  if (direct) return direct;

  const incomingClaim = db.prepare(`SELECT owner_prompt_id FROM session_continue_claims
    WHERE session_id=? AND child_generation_id=? LIMIT 1`).get(sessionId, generationId) as
    { owner_prompt_id: string | null } | undefined;
  if (incomingClaim?.owner_prompt_id) {
    const inherited = effectiveReceipt('client_message_id', [sessionId, incomingClaim.owner_prompt_id]);
    if (inherited) return { ...inherited, ownerPromptId: incomingClaim.owner_prompt_id };
  }
  return null;
}

export function hasRecoveryDraft(db: Database.Database, sessionId: string, generationId: string): boolean {
  return !!db.prepare('SELECT 1 FROM session_input_recovery WHERE app_session_id=? AND generation_id=?')
    .get(sessionId, generationId);
}

/** Exact SDK effective model context (context segments/refs), never display history. */
export function readEffectiveContextMessages(
  db: Database.Database,
  sessionId: string,
): NormalizedMessageParam[] {
  const rows = db.prepare(`
    SELECT r.message_json AS messageJson
    FROM chat_sessions c
    JOIN sdk_sessions s ON s.session_id = c.sdk_session_id
    JOIN sdk_context_segments seg ON seg.session_id = s.session_id AND seg.branch_id = s.current_branch_id
    LEFT JOIN sdk_context_refs ref ON ref.session_id = seg.session_id
      AND ref.branch_id = seg.branch_id AND ref.segment_ordinal = seg.ordinal
    JOIN sdk_message_records r ON r.record_id = CASE
      WHEN seg.kind = 'records' THEN ref.record_id
      ELSE seg.summary_record_id
    END
    WHERE c.id = ? AND r.kind = 'message'
    ORDER BY seg.ordinal, CASE WHEN seg.kind = 'records' THEN ref.ordinal ELSE -1 END
  `).all(sessionId) as { messageJson: string }[];
  const messages: NormalizedMessageParam[] = [];
  for (const row of rows) {
    const parsed = JSON.parse(row.messageJson) as NormalizedMessageParam;
    if (parsed.role === 'user' || parsed.role === 'assistant') messages.push(parsed);
  }
  return messages;
}

function isRealUserInstruction(message: NormalizedMessageParam): boolean {
  if (message.role !== 'user') return false;
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content.trim().length > 0;
  if (!Array.isArray(content) || content.length === 0) return false;
  // Pure tool_result carriers are user-role plumbing, not a new user instruction.
  return content.some(block => !(
    block && typeof block === 'object' && (block as { type?: unknown }).type === 'tool_result'
  ));
}

export function readLastEffectiveUserInstructionRecordId(db: Database.Database, sessionId: string): string | null {
  const rows = db.prepare(`
    SELECT r.record_id AS recordId, r.message_json AS messageJson
    FROM chat_sessions c
    JOIN sdk_sessions s ON s.session_id = c.sdk_session_id
    JOIN sdk_context_segments seg ON seg.session_id = s.session_id AND seg.branch_id = s.current_branch_id
    LEFT JOIN sdk_context_refs ref ON ref.session_id = seg.session_id
      AND ref.branch_id = seg.branch_id AND ref.segment_ordinal = seg.ordinal
    JOIN sdk_message_records r ON r.record_id = CASE
      WHEN seg.kind = 'records' THEN ref.record_id
      ELSE seg.summary_record_id
    END
    WHERE c.id = ? AND r.kind = 'message'
    ORDER BY seg.ordinal, CASE WHEN seg.kind = 'records' THEN ref.ordinal ELSE -1 END
  `).all(sessionId) as Array<{ recordId: string; messageJson: string }>;
  let last: string | null = null;
  for (const row of rows) {
    try {
      const message = JSON.parse(row.messageJson) as NormalizedMessageParam;
      if (isRealUserInstruction(message)) last = row.recordId;
    } catch { /* malformed effective record cannot authorize a newer instruction */ }
  }
  return last;
}

export function isGenerationStopRequested(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): boolean {
  const row = db.prepare('SELECT stop_intent FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(sessionId, generationId) as { stop_intent: string } | undefined;
  if (row?.stop_intent === 'user_cancel') return true;
  return !!db.prepare(`SELECT 1 FROM session_continue_claims
    WHERE session_id=? AND status='rejected' AND reject_reason IN ('user_cancel','stop_intent_persist_failed')
      AND (child_generation_id=? OR parent_generation_id=?) LIMIT 1`)
    .get(sessionId, generationId, generationId);
}

export function hasDurableHandoff(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): boolean {
  const row = db.prepare(`SELECT commit_token, state FROM stream_generations
    WHERE session_id=? AND generation_id=?`).get(sessionId, generationId) as
    { commit_token: string | null; state: string } | undefined;
  if (!row?.commit_token) return false;
  if (row.state !== 'persisted-awaiting-reconciliation' && row.state !== 'reconciled') return false;
  // Proof is complete only when the committed generation handed off durable
  // records. Pure legacy generations without SDK operations are still valid
  // once commit_token was issued by the stream settlement path.
  return true;
}

export interface ParentEligibilityInput {
  sessionId: string;
  parentGenerationId: string;
  now?: number;
  requireLatest?: boolean;
  requireReceipt?: boolean;
}

export type ParentEligibilityResult =
  | { ok: true; parent: ContinueGenerationRow; owner: OwnerPromptProof }
  | { ok: false; code: string; message: string; details?: Record<string, unknown> };

export function validateParentEligibility(
  db: Database.Database,
  input: ParentEligibilityInput,
): ParentEligibilityResult {
  const now = input.now ?? Date.now();
  const session = db.prepare('SELECT status FROM chat_sessions WHERE id=?').get(input.sessionId) as
    { status: string } | undefined;
  if (!session) return { ok: false, code: 'SESSION_NOT_FOUND', message: 'Session not found' };
  if (session.status !== 'active' || readSessionOrigin(db, input.sessionId)?.deleted) {
    return { ok: false, code: 'SESSION_FORBIDDEN', message: 'Session is archived, deleted or not permitted' };
  }
  const parent = readGenerationRow(db, input.sessionId, input.parentGenerationId);
  if (!parent) return { ok: false, code: 'PARENT_NOT_FOUND', message: 'Expected generation not found' };
  const durablePendingSteer = db.prepare(`SELECT 1 FROM session_pending_steers
    WHERE session_id=? AND state='pending' LIMIT 1`).get(input.sessionId);
  if (Number(parent.pending_steer ?? 0) > 0 || durablePendingSteer) {
    return {
      ok: false,
      code: 'PARENT_STEER_PENDING_MANUAL_REQUIRED',
      message: 'An accepted steering instruction is still pending delivery or explicit withdrawal; manual continuation refused',
      details: { manualVerificationRequired: true },
    };
  }

  if (input.requireLatest !== false) {
    const latestId = getLatestGenerationId(db, input.sessionId);
    if (latestId !== input.parentGenerationId) {
      return {
        ok: false,
        code: 'STALE_EXPECTED_GENERATION',
        message: 'expectedGenerationId is not the latest generation',
        details: { latestGenerationId: latestId ?? null },
      };
    }
  }
  if (parent.stop_intent === 'user_cancel') {
    return { ok: false, code: 'PARENT_USER_CANCELLED', message: 'Parent task was cancelled by the user' };
  }
  if (!parent.origin_kind || !['interactive', 'continuation'].includes(parent.origin_kind)) {
    return {
      ok: false,
      code: 'PARENT_ORIGIN_INELIGIBLE',
      message: `Cannot continue ${parent.origin_kind ?? 'legacy'} generation from chat`,
    };
  }
  if (parent.business_outcome === 'completed') {
    return { ok: false, code: 'ALREADY_COMPLETED', message: 'Parent task already completed' };
  }
  if (parent.business_outcome === 'failed') {
    return {
      ok: false,
      code: 'PARENT_FAILED_MANUAL_REQUIRED',
      message: 'Parent generation failed; manual verification required',
      details: { manualVerificationRequired: true },
    };
  }
  if (db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND ended=0 LIMIT 1')
    .get(input.sessionId, input.parentGenerationId)) {
    return { ok: false, code: 'PARENT_STILL_ACTIVE', message: 'Parent generation still has an active producer' };
  }
  if (db.prepare(`SELECT 1 FROM sdk_session_bindings b JOIN sdk_root_leases l ON l.root_session_id=b.root_session_id
    WHERE b.app_session_id=? AND l.expires_at_ms>? LIMIT 1`).get(input.sessionId, now)) {
    return { ok: false, code: 'PARENT_STILL_ACTIVE', message: 'Session still holds an active SDK root lease' };
  }
  const control = db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?')
    .get(input.sessionId, input.parentGenerationId) as { sealed: number } | undefined;
  if (control?.sealed !== 1) {
    return {
      ok: false,
      code: 'PARENT_UNSEALED_MANUAL_REQUIRED',
      message: 'Parent generation ended without a durable seal; side effects may be unknown, manual verification required',
      details: { manualVerificationRequired: true },
    };
  }
  const pendingTail = db.prepare(`SELECT 1 FROM sdk_operation_journal j
    LEFT JOIN sdk_operation_receipts r ON r.session_id=j.session_id AND r.operation_id=j.operation_id
    WHERE j.app_session_id=? AND j.generation_id=?
      AND (j.state='prepared' OR r.commit_seq IS NULL) LIMIT 1`)
    .get(input.sessionId, input.parentGenerationId);
  if (pendingTail) {
    return {
      ok: false,
      code: 'PARENT_TAIL_WRITE_UNRESOLVED_MANUAL_REQUIRED',
      message: 'Parent tail operation is unresolved; side effects may be unknown, manual verification required',
      details: { manualVerificationRequired: true },
    };
  }
  const cleanInterrupted = isCleanInterruptedManualResume(db, input.sessionId, input.parentGenerationId);
  if (parent.continuable !== 1) {
    if (!cleanInterrupted) return { ok: false, code: 'PARENT_NOT_CONTINUABLE', message: 'Parent generation is not marked continuable' };
  } else if (parent.state !== 'running' || parent.commit_token !== null || parent.terminal_seq !== null) {
    if (!cleanInterrupted) return { ok: false, code: 'PARENT_NOT_CONTINUABLE', message: 'Parent generation is not in an interrupted-active state' };
  } else if (parent.interrupted_at === null) {
    if (!cleanInterrupted) return { ok: false, code: 'PARENT_NOT_INTERRUPTED', message: 'Parent generation was not durably interrupted' };
  }
  if (input.requireReceipt !== false) {
    const owner = resolveOwnerPromptProof(db, input.sessionId, input.parentGenerationId);
    if (!owner) {
      return {
        ok: false,
        code: 'ORIGINAL_INPUT_RECEIPT_MISSING',
        message: 'Original user input receipt is missing on the current effective branch; recover the draft instead of continuing',
        details: {
          draftRecovered: hasRecoveryDraft(db, input.sessionId, input.parentGenerationId),
          manualVerificationRequired: true,
        },
      };
    }
    if (!isGenerationBranchStillCurrent(db, input.sessionId, input.parentGenerationId)) {
      return {
        ok: false,
        code: 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED',
        message: 'The SDK effective branch changed after the original input; continuation refused',
        details: { manualVerificationRequired: true },
      };
    }
    const lastUserRecordId = readLastEffectiveUserInstructionRecordId(db, input.sessionId);
    if (lastUserRecordId !== owner.recordId) {
      return {
        ok: false,
        code: 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED',
        message: 'A newer user instruction exists on the current effective branch; refuse to continue the older task automatically',
        details: {
          latestUserRecordId: lastUserRecordId,
          manualVerificationRequired: true,
        },
      };
    }
    return { ok: true, parent, owner };
  }
  const owner = resolveOwnerPromptProof(db, input.sessionId, input.parentGenerationId) ?? {
    ownerPromptId: input.parentGenerationId,
    recordId: '',
    messageId: '',
  };
  return { ok: true, parent, owner };
}

/**
 * After acquiring the SDK root lease and before each outbound model request,
 * verify the effective branch's last real user instruction still belongs to
 * the original owner prompt (pure tool_result carriers are ignored).
 */
export function isOwnerInstructionStillCurrent(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): boolean {
  const owner = resolveOwnerPromptProof(db, sessionId, generationId);
  if (!owner) return false;
  return readLastEffectiveUserInstructionRecordId(db, sessionId) === owner.recordId;
}

export interface BoundContinuationConfig {
  provider: ApiProvider | undefined;
  resolved: ReturnType<typeof resolveProvider>;
  providerId: string;
  model: string | undefined;
  modelSelectionId: string | undefined;
  cwd: string;
  agentId: string | undefined;
}

export interface SessionBindingRow {
  status: string;
  provider_id: string;
  model: string;
  model_selection_id: string;
  sdk_cwd: string;
  working_directory: string;
  workspace_directory: string;
  agent_id: string;
}

export function readSessionBinding(db: Database.Database, sessionId: string): SessionBindingRow | undefined {
  return db.prepare(`SELECT status, provider_id, model, model_selection_id, sdk_cwd, working_directory,
    workspace_directory, agent_id FROM chat_sessions WHERE id=?`).get(sessionId) as SessionBindingRow | undefined;
}

/**
 * Strictly resolve and validate the parent's frozen expert/provider/model/cwd
 * binding. No silent provider/model/directory fallback is allowed for manual
 * continuation.
 */
function isLoopbackBaseUrl(baseUrl: string | null | undefined): boolean {
  if (!baseUrl) return false;
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '::1' || host === '[::1]'
      || host === '0.0.0.0' || /^127\./.test(host) || host.endsWith('.localhost');
  } catch {
    return false;
  }
}

/**
 * Credential readiness is independent from the configuration digest. Keyless
 * anonymous endpoints are allowed only for local/loopback services; remote
 * providers (api_key or auth_token auth style) require a non-empty credential.
 */
export function providerCredentialReady(provider: ApiProvider): boolean {
  if (typeof provider.api_key === 'string' && provider.api_key.trim().length > 0) return true;
  return isLoopbackBaseUrl(provider.base_url);
}

/**
 * Ordinary G outbound guard: re-check session lifecycle/branch and the bound
 * provider/preset digest plus credential readiness without imposing C-only
 * continuation identity (parent model/handoff/origin) rules on ordinary turns.
 */
export function resolveBoundOrdinaryConfig(
  db: Database.Database,
  sessionId: string,
  generationId: string,
): { ok: true } | { ok: false; code: string; message: string } {
  const row = readGenerationRow(db, sessionId, generationId);
  if (!row) {
    // Direct streamChat callers/tests may supply generation IDs without a
    // registered stream generation; ordinary route turns always have one.
    return { ok: true };
  }
  const session = readSessionBinding(db, sessionId);
  if (!session) return { ok: false, code: 'SESSION_NOT_FOUND', message: 'Session not found' };
  if (session.status !== 'active' || readSessionOrigin(db, sessionId)?.deleted) {
    return { ok: false, code: 'SESSION_FORBIDDEN', message: 'Session is archived, deleted or not permitted' };
  }
  if (!isGenerationBranchStillCurrent(db, sessionId, generationId)) {
    return { ok: false, code: 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED', message: 'Effective branch changed after input' };
  }
  if (row.bound_provider_id) {
    if ((session.provider_id || '') !== row.bound_provider_id) {
      return { ok: false, code: 'BOUND_PROVIDER_CHANGED', message: 'Session provider changed after send acceptance' };
    }
    const provider = getProvider(row.bound_provider_id);
    if (!provider) return { ok: false, code: 'BOUND_PROVIDER_UNAVAILABLE', message: 'Bound provider unavailable' };
    const currentDigest = computeProviderBindingDigestForProvider(db, provider);
    if (!row.bound_provider_digest || !currentDigest || row.bound_provider_digest !== currentDigest) {
      return {
        ok: false,
        code: currentDigest ? 'BOUND_PROVIDER_CONFIG_CHANGED' : 'BOUND_PROVIDER_CONFIG_UNPROVEN',
        message: 'Provider endpoint/protocol/model preset changed after send acceptance',
      };
    }
    if (!providerCredentialReady(provider)) {
      return { ok: false, code: 'BOUND_PROVIDER_CREDENTIAL_REQUIRED', message: 'Provider credentials are not ready' };
    }
  }
  return { ok: true };
}

export function resolveBoundContinuationConfig(
  db: Database.Database,
  sessionId: string,
  parent: ContinueGenerationRow,
): { ok: true; config: BoundContinuationConfig } | { ok: false; code: string; message: string; details?: Record<string, unknown> } {
  const session = readSessionBinding(db, sessionId);
  if (!session) return { ok: false, code: 'SESSION_NOT_FOUND', message: 'Session not found' };
  if (session.status !== 'active' || readSessionOrigin(db, sessionId)?.deleted) {
    return {
      ok: false,
      code: 'SESSION_FORBIDDEN',
      message: 'Session is archived, deleted or not permitted',
      details: { manualVerificationRequired: true },
    };
  }
  if (!isGenerationBranchStillCurrent(db, sessionId, parent.generation_id)) {
    return {
      ok: false,
      code: 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED',
      message: 'The SDK effective branch changed after the original input; continuation refused',
      details: { manualVerificationRequired: true },
    };
  }
  const currentProviderId = session.provider_id || '';
  const normalizedBoundProvider = parent.bound_provider_id ?? '';
  const boundProviderId = normalizedBoundProvider || currentProviderId;
  if (normalizedBoundProvider !== currentProviderId) {
    return {
      ok: false,
      code: 'BOUND_PROVIDER_CHANGED',
      message: 'Session provider changed after the original turn; continuation refused',
      details: { boundProviderId: parent.bound_provider_id, currentProviderId },
    };
  }
  let provider: ApiProvider | undefined;
  if (boundProviderId) {
    provider = getProvider(boundProviderId);
    if (!provider) {
      return {
        ok: false,
        code: 'BOUND_PROVIDER_UNAVAILABLE',
        message: 'Original provider is no longer available; continuation refused',
        details: { boundProviderId },
      };
    }
    // Compute from the exact provider object about to be sent, not from a
    // second mutable DB read. Registration/claim/dispatch all verify the same
    // frozen non-sensitive binding.
    const currentDigest = computeProviderBindingDigestForProvider(db, provider);
    const boundDigest = parent.bound_provider_digest ?? '';
    if (!boundDigest || !currentDigest) {
      return {
        ok: false,
        code: 'BOUND_PROVIDER_CONFIG_UNPROVEN',
        message: 'Original provider configuration digest is missing or unreadable; continuation refused',
        details: { boundProviderId, manualVerificationRequired: true },
      };
    }
    if (boundDigest !== currentDigest) {
      return {
        ok: false,
        code: 'BOUND_PROVIDER_CONFIG_CHANGED',
        message: 'Provider endpoint/protocol/model catalog changed after the original turn; continuation refused',
        details: { boundProviderId, manualVerificationRequired: true },
      };
    }
    // Digest equality proves configuration continuity, not account/credential
    // readiness. Verify credential readiness independently by auth style:
    // local/loopback anonymous services are allowed without a key; remote
    // providers require a non-empty credential.
    if (!providerCredentialReady(provider)) {
      return {
        ok: false,
        code: 'BOUND_PROVIDER_CREDENTIAL_REQUIRED',
        message: 'Bound provider requires credentials that are not currently ready; continuation refused',
        details: { boundProviderId, manualVerificationRequired: true },
      };
    }
  } else if (parent.bound_provider_digest) {
    return {
      ok: false,
      code: 'BOUND_PROVIDER_CONFIG_CHANGED',
      message: 'Provider binding changed after the original turn; continuation refused',
      details: { manualVerificationRequired: true },
    };
  }
  // /chat freezes the resolved actual model into session.model and bound_model
  // at registration; a later real model change must still be rejected.
  const currentModel = session.model || '';
  const boundModel = parent.bound_model ?? currentModel;
  if ((parent.bound_model ?? '') !== currentModel) {
    return {
      ok: false,
      code: 'BOUND_MODEL_CHANGED',
      message: 'Session model changed after the original turn; continuation refused',
      details: { boundModel: parent.bound_model, currentModel },
    };
  }
  const currentSelection = session.model_selection_id || '';
  if ((parent.bound_model_selection_id ?? '') !== currentSelection) {
    return {
      ok: false,
      code: 'BOUND_MODEL_SELECTION_CHANGED',
      message: 'Session model selection changed after the original turn; continuation refused',
    };
  }
  // Resolve from the frozen provider object so the outbound request uses the
  // exact endpoint/protocol/credential snapshot that just passed verification.
  const resolved = resolveForAgentRuntime(provider, {
    model: boundModel || undefined,
    sessionModel: boundModel || undefined,
    skipFallback: true,
  });
  if (boundProviderId && resolved.provider?.id !== boundProviderId) {
    return {
      ok: false,
      code: 'BOUND_PROVIDER_UNAVAILABLE',
      message: 'Bound provider could not be resolved without fallback; continuation refused',
      details: { boundProviderId, resolvedProviderId: resolved.provider?.id ?? null },
    };
  }
  if (boundModel) {
    if (resolved.model !== boundModel) {
      return {
        ok: false,
        code: 'BOUND_MODEL_UNAVAILABLE',
        message: 'Original model is unavailable for the bound provider; continuation refused',
        details: { boundModel, resolvedModel: resolved.model ?? null },
      };
    }
    if (resolved.availableModels.length > 0 && !resolved.availableModels.some(model => model.modelId === boundModel)) {
      return {
        ok: false,
        code: 'BOUND_MODEL_UNAVAILABLE',
        message: 'Original model is not in the bound provider catalog; continuation refused',
        details: { boundModel },
      };
    }
    const boundSelection = parent.bound_model_selection_id ?? '';
    if (boundSelection && resolved.availableModels.length > 0
      && !resolved.availableModels.some(model => (
        ((model.selectionId || model.modelId) === boundSelection) && model.modelId === boundModel
      ))) {
      return {
        ok: false,
        code: 'BOUND_MODEL_UNAVAILABLE',
        message: 'Original model selection is not in the bound provider catalog; continuation refused',
        details: { boundModel, boundSelection },
      };
    }
  }
  const currentCwd = session.sdk_cwd || session.working_directory || session.workspace_directory || '';
  const boundCwd = parent.bound_cwd ?? currentCwd;
  if ((parent.bound_cwd ?? '') !== currentCwd) {
    return {
      ok: false,
      code: 'BOUND_CWD_CHANGED',
      message: 'Session working directory changed after the original turn; continuation refused',
      details: { boundCwd: parent.bound_cwd, currentCwd },
    };
  }
  if (!boundCwd || !isExistingDirectory(boundCwd)) {
    return {
      ok: false,
      code: 'BOUND_CWD_INVALID',
      message: 'Original working directory is missing or invalid; continuation refused',
      details: { boundCwd: boundCwd || null },
    };
  }
  const currentAgentId = session.agent_id || '';
  const boundAgentId = parent.bound_agent_id ?? currentAgentId;
  if ((parent.bound_agent_id ?? '') !== currentAgentId) {
    return {
      ok: false,
      code: 'BOUND_AGENT_CHANGED',
      message: 'Session expert changed after the original turn; continuation refused',
      details: { boundAgentId: parent.bound_agent_id, currentAgentId },
    };
  }
  if (boundAgentId) {
    const agentConfig = getAgentConfig(boundAgentId);
    if (!agentConfig?.config) {
      return {
        ok: false,
        code: 'BOUND_AGENT_UNAVAILABLE',
        message: 'Original expert configuration is no longer available; continuation refused',
        details: { boundAgentId },
      };
    }
    const currentDigest = computeAgentBindingDigest(db, boundAgentId);
    const boundDigest = parent.bound_agent_digest ?? '';
    if (!boundDigest || !currentDigest) {
      return {
        ok: false,
        code: 'BOUND_AGENT_CONFIG_UNPROVEN',
        message: 'Original expert configuration digest is missing or unreadable; continuation refused',
        details: { boundAgentId, manualVerificationRequired: true },
      };
    }
    if (boundDigest !== currentDigest) {
      return {
        ok: false,
        code: 'BOUND_AGENT_CONFIG_CHANGED',
        message: 'Expert prompt/tool/permission configuration changed after the original turn; continuation refused',
        details: { boundAgentId, manualVerificationRequired: true },
      };
    }
  } else if (parent.bound_agent_digest) {
    return {
      ok: false,
      code: 'BOUND_AGENT_CONFIG_CHANGED',
      message: 'Expert binding changed after the original turn; continuation refused',
      details: { manualVerificationRequired: true },
    };
  }
  return {
    ok: true,
    config: {
      provider: resolved.provider,
      resolved,
      providerId: boundProviderId,
      model: resolved.model || boundModel || undefined,
      modelSelectionId: session.model_selection_id || undefined,
      cwd: boundCwd,
      agentId: boundAgentId || undefined,
    },
  };
}

export function generationDidFail(businessOutcome: string): boolean {
  return businessOutcome === 'failed';
}
