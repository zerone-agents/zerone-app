import { NextResponse } from 'next/server';
import { getPendingCollect, getPendingCollectGenerations, getPendingCollects } from '@/lib/pending-collects';
import { getStreamRegistry } from '@/lib/stream-registry';
import {
  activateShutdownBatch,
  getDb,
  getProcessIdentity,
  markBatchDraining,
  persistShutdownBatch,
  recordShutdownItemDrainResult,
  type ShutdownIntent,
  type ShutdownUserDecision,
} from '@/lib/db';
import {
  beginPreparingShutdown,
  enterAwaitingChoice,
  tryStartProceedingDrain,
  type ShutdownResponsePayload,
} from '@/lib/shutdown-gate';
import { verifyGenerationDrainProof } from '@/lib/shutdown-proof';
import { initializeBootStateOnce } from '@/lib/auto-resume-boot';

export const runtime = 'nodejs';

const SHUTDOWN_DRAIN_MS = 4_000;

interface GenerationKeyPayload {
  processId?: string;
  sessionId: string;
  generationId: string;
}

interface ShutdownRequestBody {
  shutdownId?: string;
  intent?: ShutdownIntent;
  source?: string;
  fromVersion?: string;
  approvedGenerationKeys?: GenerationKeyPayload[];
  vetoedGenerationKeys?: GenerationKeyPayload[];
  allowAutoResume?: boolean;
  accountKey?: string | null;
  proceedWithoutAutoResume?: boolean;
  deferActivation?: boolean;
  drainTimeoutMs?: number;
}

function isAuthorized(request: Request): boolean {
  const shutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  const authorization = request.headers.get('authorization');
  if (shutdownToken && authorization === `Bearer ${shutdownToken}`) return true;
  if (process.env.NODE_ENV !== 'development') return false;
  const hostname = new URL(request.url).hostname;
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
}

function keyId(processId: string, sessionId: string, generationId: string): string {
  return `${processId}::${sessionId}::${generationId}`;
}

function waitWithTimeout(tasks: Promise<unknown>[], timeoutMs: number): Promise<boolean> {
  if (tasks.length === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), timeoutMs);
    Promise.allSettled(tasks).then((results) => {
      clearTimeout(timeout);
      resolve(results.every(result => result.status === 'fulfilled'));
    });
  });
}

function collectExactSnapshot(processId: string): Array<{ processId: string; sessionId: string; generationId: string }> {
  const registry = getStreamRegistry();
  const seen = new Set<string>();
  const snapshot: Array<{ processId: string; sessionId: string; generationId: string }> = [];

  for (const active of registry.getActiveGenerationSnapshots()) {
    const id = keyId(processId, active.sessionId, active.generationId);
    if (seen.has(id)) continue;
    seen.add(id);
    snapshot.push({ processId, sessionId: active.sessionId, generationId: active.generationId });
  }
  // Include terminal generations whose collector promise has not settled yet.
  for (const pending of getPendingCollectGenerations()) {
    const id = keyId(processId, pending.sessionId, pending.generationId);
    if (seen.has(id)) continue;
    seen.add(id);
    snapshot.push({ processId, sessionId: pending.sessionId, generationId: pending.generationId });
  }
  return snapshot;
}

/**
 * Stop active chats before Electron tears down the local server.
 * Supports both legacy empty-body calls and P1 structured shutdown contracts:
 * - Full-chain shutdown gate (`preparing_shutdown` -> `draining`).
 * - Choice before interrupt (`awaiting_choice` mutex with `abort`/`proceed`).
 * - Per-generation collector & durable proof verification.
 * - Unactivated batch default (`activated = 0`) until drain verification succeeds.
 */
export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: ShutdownRequestBody = {};
  try {
    const text = await request.text();
    if (text.trim()) body = JSON.parse(text) as ShutdownRequestBody;
  } catch {
    body = {};
  }

  const processId = getProcessIdentity();
  const isStructured = typeof body.shutdownId === 'string' && body.shutdownId.length > 0;
  const shutdownId = isStructured ? body.shutdownId! : `legacy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const intent: ShutdownIntent = body.intent ?? 'quit';
  const source = body.source ?? 'shutdown-api';
  const fromVersion = body.fromVersion ?? '0.0.0';
  const drainTimeoutMs = typeof body.drainTimeoutMs === 'number' && body.drainTimeoutMs > 0
    ? body.drainTimeoutMs
    : SHUTDOWN_DRAIN_MS;

  const prep = beginPreparingShutdown(shutdownId);
  if (!prep.ok) {
    return NextResponse.json({
      error: 'Another shutdown is already active',
      code: prep.code,
      activeShutdownId: prep.activeShutdownId,
    }, { status: 409 });
  }
  if (prep.reusedTerminal) {
    if (prep.reusedTerminal.aborted && body.proceedWithoutAutoResume) {
      return NextResponse.json({
        error: 'Shutdown was aborted',
        code: 'SHUTDOWN_ABORTED',
        aborted: true,
      }, { status: 409 });
    }
    return NextResponse.json(prep.reusedTerminal, { status: 200 });
  }
  if (prep.existingDrain) {
    const settled = await prep.existingDrain;
    return NextResponse.json(settled, { status: 200 });
  }

  const snapshot = collectExactSnapshot(processId);
  const approvedSet = new Set(
    (body.approvedGenerationKeys ?? [])
      .filter(k => typeof k.processId === 'string' && k.processId.length > 0 && k.processId === processId)
      .map(k => keyId(k.processId!, k.sessionId, k.generationId)),
  );
  const vetoedSet = new Set(
    (body.vetoedGenerationKeys ?? [])
      .filter(k => typeof k.processId === 'string' && k.processId.length > 0 && k.processId === processId)
      .map(k => keyId(k.processId!, k.sessionId, k.generationId)),
  );

  const itemsWithDecision = snapshot.map((entry) => {
    const id = keyId(entry.processId, entry.sessionId, entry.generationId);
    let userDecision: ShutdownUserDecision = 'ineligible';
    if (vetoedSet.has(id)) {
      userDecision = 'vetoed';
    } else if (approvedSet.has(id)) {
      userDecision = 'approved';
    } else if (isStructured && (body.approvedGenerationKeys?.length || body.vetoedGenerationKeys?.length)) {
      // New or replaced generation that appeared after prompt confirmation:
      // NEVER inherits this batch's authorization.
      userDecision = 'unconfirmed_after_prompt';
    }
    return { ...entry, userDecision };
  });

  // Persist intent & user decisions (including vetoes) BEFORE interrupting.
  let intentPersisted = false;
  let localBootId: string | null = null;
  if (isStructured && !body.proceedWithoutAutoResume) {
    try {
      const db = getDb();
      // Only proceed if THIS server instance succeeded in rotating boot_id.
      const bootInit = initializeBootStateOnce(db);
      if (!bootInit.rotationSucceeded || !bootInit.bootState?.current_boot_id) {
        throw new Error('Boot rotation failed for this server instance');
      }
      localBootId = bootInit.bootState.current_boot_id;
      persistShutdownBatch(db, {
        shutdownId,
        bootId: localBootId,
        intent,
        source,
        fromVersion,
        globalAutoResume: body.allowAutoResume === true,
        accountKey: body.accountKey ?? null,
        items: itemsWithDecision,
      });
      intentPersisted = true;
    } catch {
      intentPersisted = false;
      enterAwaitingChoice(shutdownId);
      const awaitingPayload: ShutdownResponsePayload = {
        shutdownId,
        processId,
        drained: false,
        intentPersisted: false,
        requiresUserChoice: true,
        interruptedSessionIds: [],
        results: itemsWithDecision.map(item => ({
          processId: item.processId,
          sessionId: item.sessionId,
          generationId: item.generationId,
          userDecision: item.userDecision,
          drainStatus: 'pending',
          hasDurableProof: false,
        })),
      };
      return NextResponse.json(awaitingPayload, { status: 200 });
    }
  }

  const proceed = tryStartProceedingDrain(shutdownId, async (): Promise<ShutdownResponsePayload> => {
    const registry = getStreamRegistry();
    const drainSnapshot = collectExactSnapshot(processId);

    // Ensure any generation that slipped in before gate transition is tracked
    // for drain (without inheriting authorization).
    const knownKeys = new Set(itemsWithDecision.map(i => keyId(i.processId, i.sessionId, i.generationId)));
    const allItems = [...itemsWithDecision];
    for (const entry of drainSnapshot) {
      const id = keyId(entry.processId, entry.sessionId, entry.generationId);
      if (!knownKeys.has(id)) {
        knownKeys.add(id);
        allItems.push({ ...entry, userDecision: 'unconfirmed_after_prompt' });
      }
    }

    if (intentPersisted) {
      try {
        markBatchDraining(getDb(), shutdownId);
      } catch {
        // Proceed with drain even if status update fails; batch stays activated=0.
      }
    }

    const legacySessionIds = registry.getActiveSessionIds();
    const perItemResults: ShutdownResponsePayload['results'] = [];

    const drainTasks = allItems.map(async (item) => {
      const collector = getPendingCollect(item.sessionId, item.generationId);
      const completion = registry.waitForCompletion(item.sessionId, { generationId: item.generationId });
      registry.interruptGeneration(item.sessionId, item.generationId);

      const tasks: Promise<unknown>[] = [completion];
      if (collector) tasks.push(collector);
      const itemDrained = await waitWithTimeout(tasks, drainTimeoutMs);

      let drainStatus: 'drained_with_proof' | 'drain_timeout' | 'already_user_cancelled' | 'ineligible_after_verify' =
        itemDrained ? 'ineligible_after_verify' : 'drain_timeout';
      let hasDurableProof = false;
      let proofDetail: Record<string, unknown> | null = null;

      if (itemDrained) {
        try {
          const proof = verifyGenerationDrainProof(getDb(), item.sessionId, item.generationId);
          if (proof.ok) {
            drainStatus = 'drained_with_proof';
            hasDurableProof = true;
            proofDetail = { handedOff: proof.handedOff, sealed: proof.sealed, cleanInterrupted: proof.cleanInterrupted };
          } else if (proof.code === 'USER_CANCELLED') {
            drainStatus = 'already_user_cancelled';
            proofDetail = { code: proof.code };
          } else {
            drainStatus = 'ineligible_after_verify';
            proofDetail = { code: proof.code };
          }
        } catch {
          drainStatus = 'ineligible_after_verify';
        }
      }

      if (intentPersisted) {
        try {
          recordShutdownItemDrainResult(getDb(), {
            shutdownId,
            processId: item.processId,
            sessionId: item.sessionId,
            generationId: item.generationId,
            drainStatus,
            hasDurableProof,
            proofDetail,
          });
        } catch {
          // Never synthesize completion or overwrite user_decision on DB error.
        }
      }

      perItemResults.push({
        processId: item.processId,
        sessionId: item.sessionId,
        generationId: item.generationId,
        userDecision: item.userDecision,
        drainStatus,
        hasDurableProof,
      });

      return itemDrained;
    });

    // Also interrupt any legacy active sessions that had no generation snapshot.
    for (const sid of legacySessionIds) {
      if (!allItems.some(i => i.sessionId === sid)) {
        registry.interrupt(sid);
      }
    }

    const legacyCollects = allItems.length === 0
      ? (await waitWithTimeout(getPendingCollects(), drainTimeoutMs))
      : true;
    const itemOutcomes = await Promise.all(drainTasks);
    const drained = legacyCollects && itemOutcomes.every(Boolean);

    if (intentPersisted && localBootId && body.allowAutoResume === true && !body.deferActivation) {
      try {
        activateShutdownBatch(getDb(), shutdownId, drained ? 'completed' : 'degraded', Date.now(), localBootId);
      } catch {
        // Leave activated = 0 on failure.
      }
    }

    return {
      shutdownId,
      processId,
      drained,
      intentPersisted,
      requiresUserChoice: false,
      interruptedSessionIds: [...new Set([...allItems.map(i => i.sessionId), ...legacySessionIds])],
      results: perItemResults,
    };
  });

  if (!proceed.ok) {
    return NextResponse.json({
      error: proceed.code === 'SHUTDOWN_ABORTED' ? 'Shutdown was aborted' : 'Shutdown not found',
      code: proceed.code,
    }, { status: 409 });
  }

  const finalPayload = await proceed.promise;
  return NextResponse.json(finalPayload, { status: 200 });
}
