import { NextRequest } from 'next/server';
import { getSession, acquireSessionLock, releaseSessionLock, setSessionRuntimeStatus, getDb, ContinueClaimStore } from '@/lib/db';
import type { ChatSession } from '@/types';
import crypto from 'crypto';

type ChatRequestBody = SendMessageRequest & {
  clientMessageId?: string;
  queueItemId?: string;
  files?: import('@/types').FileAttachment[];
  toolTimeout?: number;
  provider_id?: string;
  model_selection_id?: string;
  userPromptAppend?: string;
  skillName?: string;
  skillSourceId?: string;
  autoTrigger?: boolean;
  cronRun?: boolean;
  cronExecution?: { executionId: string; taskId: string; claimEpoch: number; clientMessageId: string };
  thinking?: unknown;
  effort?: string;
  enableFileCheckpointing?: boolean;
  displayOverride?: string;
};

interface SendMessageRequest {
  session_id: string;
  content: string;
  model?: string;
}

export interface RequestValidationResult {
  sessionId: string;
  body: ChatRequestBody;
  session: ChatSession;
  lockId: string;
  preparationId: string;
}

export async function validateChatRequestAsync(
  request: NextRequest,
): Promise<RequestValidationResult | { error: Response }> {
  const body: ChatRequestBody = await request.json();
  const { session_id, content } = body;

  if (!session_id || !content) {
    return {
      error: new Response(JSON.stringify({ error: 'session_id and content are required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }

  const session = getSession(session_id);
  if (!session) {
    return {
      error: new Response(JSON.stringify({ error: 'Session not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }
  const lockId = crypto.randomBytes(8).toString('hex');
  const preparationId = `chat-prep-${crypto.randomUUID()}`;
  const db = getDb();
  let lockAcquired = false;
  // Session lock, running status and preparation row become visible in one
  // transaction; /interrupt can never observe running without a stop target.
  db.transaction(() => {
    lockAcquired = acquireSessionLock(session_id, lockId, `chat-${process.pid}`, 600);
    if (!lockAcquired) return;
    setSessionRuntimeStatus(session_id, 'running');
    const claims = new ContinueClaimStore(db);
    claims.beginPreparationAtomic(
      session_id,
      claims.getLatestGenerationId(session_id) ?? '',
      preparationId,
    );
  })();
  if (!lockAcquired) {
    return {
      error: new Response(
        JSON.stringify({ error: 'Session is busy processing another request', code: 'SESSION_BUSY' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    };
  }

  return { sessionId: session_id, body, session, lockId, preparationId };
}

export function releaseResources(sessionId: string, lockId: string, errorMessage?: string): void {
  try {
    releaseSessionLock(sessionId, lockId);
    setSessionRuntimeStatus(sessionId, 'idle', errorMessage);
  } catch { /* best effort */ }
}
