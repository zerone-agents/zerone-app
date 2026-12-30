import { NextResponse } from 'next/server';
import { getPendingCollectGenerations } from '@/lib/pending-collects';
import { getStreamRegistry } from '@/lib/stream-registry';
import { getDb, getProcessIdentity } from '@/lib/db';
import { readGenerationRow } from '@/lib/continuation-guards';
import { hasPendingPermissionRequest } from '@/lib/db/permission-expiry';
import { getPendingQuestions } from '@/lib/question-registry';

export const runtime = 'nodejs';

function isAuthorized(request: Request): boolean {
  const shutdownToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  const authorization = request.headers.get('authorization');
  if (shutdownToken && authorization === `Bearer ${shutdownToken}`) return true;
  if (process.env.NODE_ENV !== 'development') return false;
  const hostname = new URL(request.url).hostname;
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const processId = getProcessIdentity();
  const registry = getStreamRegistry();
  const db = getDb();
  const seen = new Set<string>();
  const targets: Array<{ sessionId: string; generationId: string }> = [];

  for (const active of registry.getActiveGenerationSnapshots()) {
    const key = `${active.sessionId}::${active.generationId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(active);
  }
  for (const pending of getPendingCollectGenerations()) {
    const key = `${pending.sessionId}::${pending.generationId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(pending);
  }

  const candidates = targets.map(({ sessionId, generationId }) => {
    const row = readGenerationRow(db, sessionId, generationId);
    const session = db.prepare('SELECT title FROM chat_sessions WHERE id = ?')
      .get(sessionId) as { title?: string } | undefined;

    let blockReason: string | null = null;
    if (!row) {
      blockReason = 'UNSUPPORTED_STATE';
    } else if (!row.origin_kind || !['interactive', 'continuation'].includes(row.origin_kind)) {
      blockReason = 'NON_INTERACTIVE_ORIGIN';
    } else if (row.stop_intent !== 'none') {
      blockReason = 'USER_CANCELLED';
    } else if (hasPendingPermissionRequest(db, sessionId)) {
      blockReason = 'PENDING_PERMISSION';
    } else if (getPendingQuestions(sessionId).length > 0) {
      blockReason = 'PENDING_QUESTIONS';
    } else if (Number(row.pending_steer ?? 0) > 0) {
      blockReason = 'PENDING_STEER';
    } else if (Number(row.auto_continue_used ?? 0) >= 1) {
      blockReason = 'RETRY_BUDGET_EXHAUSTED';
    }

    return {
      processId,
      sessionId,
      generationId,
      title: session?.title ?? sessionId,
      originKind: row?.origin_kind ?? null,
      eligibleForAutoResume: blockReason === null,
      blockReason,
    };
  });

  return NextResponse.json({ processId, candidates }, { status: 200 });
}
