import { getStreamRegistry } from '@/lib/stream-registry';
import { computeOwnerPauseReason } from './owner-context';
import type { OwnerCronRunContext } from './owner-cron-controller';

export class CronSessionBusyError extends Error {
  constructor(message = 'Session is busy processing another request') {
    super(message);
    this.name = 'CronSessionBusyError';
  }
}

export class CronStoppedError extends Error {
  constructor(message = 'Cron chat runtime stopped before completion') {
    super(message);
    this.name = 'CronStoppedError';
  }
}

/** Exact pre-start shutdown rejection: the chat route guarantees no generation started. */
export class CronShutdownNotStartedError extends Error {
  readonly code = 'CRON_SHUTDOWN_NOT_STARTED';
  constructor(message = 'Chat API rejected Cron before start due to shutdown') {
    super(message);
    this.name = 'CronShutdownNotStartedError';
  }
}

function getServerBaseUrl(): string {
  const port = process.env.PORT || process.env.SERVER_PORT || '3000';
  return `http://127.0.0.1:${port}`;
}

export function buildOwnedCronPrompt(ctx: Pick<OwnerCronRunContext, 'task' | 'executionId' | 'coalescedCount' | 'scheduledStart' | 'scheduledEnd'>): string {
  const name = ctx.task.name || ctx.task.prompt.slice(0, 30);
  const merged = ctx.coalescedCount > 1 ? ` · 合并 ${ctx.coalescedCount} 次` : '';
  return [
    `[Cron 定时任务 · ${name}${merged}]`,
    `<cron_source origin="cron" task_id="${ctx.task.id}" execution_id="${ctx.executionId}" coalesced_count="${ctx.coalescedCount}" scheduled_start="${ctx.scheduledStart ?? ''}" scheduled_end="${ctx.scheduledEnd ?? ''}" />`,
    '',
    ctx.task.prompt,
  ].join('\n');
}

/**
 * Default handoff into the owning chat session through the internal /api/chat
 * entry. Does not create a hidden session and does not override model,
 * permission profile, or title. Aborts only the exact Cron generation via the
 * stream registry (never interruptOrLatch).
 */
export async function executeOwnedCronInSession(
  ctx: OwnerCronRunContext & { fetchImpl?: typeof fetch; baseUrl?: string },
): Promise<{ output?: string }> {
  const doFetch = ctx.fetchImpl ?? fetch;
  const baseUrl = ctx.baseUrl ?? getServerBaseUrl();
  const prompt = buildOwnedCronPrompt(ctx);
  const registry = getStreamRegistry();
  // Re-check the trusted account/binding right before starting the executor;
  // a logout/account switch scheduled before this microtask must not hand off.
  const bindingReason = computeOwnerPauseReason({
    owner_session_id: ctx.task.ownerSessionId,
    owner_account_id: ctx.task.ownerAccountId,
    owner_workspace: ctx.task.ownerWorkspace,
  });
  if (bindingReason) {
    const code = bindingReason.includes('ACCOUNT') ? 'CRON_ACCOUNT_CHANGED' : 'CRON_BINDING_PAUSED';
    throw Object.assign(new Error(bindingReason), { code });
  }
  let confirmedGenerationId: string | null = null;
  // Listen before awaiting the HTTP receipt: the route may already have
  // registered/bound the generation while the response is still in flight.
  // Only a still-current claim epoch may interrupt; stale epoch abort listeners
  // must never stop a replacement generation bound at a newer epoch.
  const interruptBoundGeneration = () => {
    if (ctx.isClaimCurrent && !ctx.isClaimCurrent()) return;
    const target = ctx.getBoundGenerationId?.() ?? confirmedGenerationId;
    if (target) registry.interruptGeneration(ctx.sessionId, target);
  };
  ctx.signal.addEventListener('abort', interruptBoundGeneration, { once: true });

  try {
    const response = await doFetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: ctx.sessionId,
      content: prompt,
      autoTrigger: true,
      cronExecution: {
        executionId: ctx.executionId,
        taskId: ctx.task.id,
        claimEpoch: ctx.claimEpoch,
        clientMessageId: ctx.clientMessageId,
      },
    }),
    signal: ctx.signal,
  });

  if (response.status === 409) {
    const text = await response.text();
    if (text.includes('SESSION_BUSY')) throw new CronSessionBusyError();
    if (text.includes('CRON_CLAIM_REVOKED')) {
      throw Object.assign(new Error('Cron execution claim was revoked'), { name: 'AbortError' });
    }
    if (text.includes('CRON_ACCOUNT_CHANGED')) {
      throw Object.assign(new Error('Owning account changed before Cron handoff'), { code: 'CRON_ACCOUNT_CHANGED' });
    }
    throw new Error(`HTTP 409: ${text}`);
  }
  if (response.status === 503) {
    const text = await response.text();
    let body: { code?: unknown; started?: unknown; retryable?: unknown } | undefined;
    try {
      body = JSON.parse(text) as { code?: unknown; started?: unknown; retryable?: unknown };
    } catch { /* non-JSON 503 is an unknown result */ }
    if (body && body.code === 'SHUTDOWN_IN_PROGRESS' && body.started === false && body.retryable === true) {
      throw new CronShutdownNotStartedError(text);
    }
    throw new Error(`HTTP 503: ${text}`);
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }

  const started = await response.json() as { started?: boolean; sessionId?: string; generationId?: string };
  if (!started.started || started.sessionId !== ctx.sessionId) {
    throw new Error('Chat API did not acknowledge the owning session runtime');
  }
    confirmedGenerationId = started.generationId ?? ctx.getBoundGenerationId?.() ?? null;
    if (!confirmedGenerationId) throw new Error('Chat API did not return a generation id for Cron handoff');

    // If cancelled while POST was in flight, stop only the just-registered Cron generation.
    if (ctx.signal.aborted || !ctx.isClaimCurrent()) {
      interruptBoundGeneration();
      throw Object.assign(new Error('Cron execution cancelled before handoff'), { name: 'AbortError' });
    }

    if (!ctx.confirmHandoff({ generationId: confirmedGenerationId, messageReceipt: ctx.clientMessageId })) {
      interruptBoundGeneration();
      throw Object.assign(new Error('Cron handoff confirmation rejected for closed claim'), { name: 'AbortError' });
    }

    if (ctx.signal.aborted) {
      interruptBoundGeneration();
      throw Object.assign(new Error('Cron execution timed out or aborted'), { name: 'AbortError' });
    }
    const terminal = await registry.waitForCompletion(ctx.sessionId, { generationId: confirmedGenerationId, signal: ctx.signal });
    if (ctx.signal.aborted || !ctx.isClaimCurrent()) {
      throw Object.assign(new Error('Cron execution cancelled'), { name: 'AbortError' });
    }
    if (!terminal) throw new Error(`Cron generation ${confirmedGenerationId} was not registered for session ${ctx.sessionId}`);
    if (terminal.phase === 'error' || terminal.error) {
      throw new Error(terminal.error || 'Cron chat runtime failed');
    }
    if (terminal.phase === 'stopped') throw new CronStoppedError();
    if (terminal.phase !== 'completed') throw new Error(`Unexpected Cron chat runtime phase: ${terminal.phase}`);
    return { output: terminal.finalMessageContent ?? terminal.streamingContent ?? '' };
  } finally {
    ctx.signal.removeEventListener('abort', interruptBoundGeneration);
  }
}
