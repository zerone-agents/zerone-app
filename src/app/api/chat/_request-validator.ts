import { NextRequest } from 'next/server';
import { getSession, acquireSessionLock, releaseSessionLock, setSessionRuntimeStatus } from '@/lib/db';
import type { ChatSession } from '@/types';
import crypto from 'crypto';

type ChatRequestBody = SendMessageRequest & {
  files?: import('@/types').FileAttachment[];
  toolTimeout?: number;
  provider_id?: string;
  userPromptAppend?: string;
  autoTrigger?: boolean;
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
  console.log('[chat API] session agent_id:', session.agent_id || 'NONE', 'model:', session.model, 'provider_id:', session.provider_id);

  const lockId = crypto.randomBytes(8).toString('hex');
  const lockAcquired = acquireSessionLock(session_id, lockId, `chat-${process.pid}`, 600);
  if (!lockAcquired) {
    return {
      error: new Response(
        JSON.stringify({ error: 'Session is busy processing another request', code: 'SESSION_BUSY' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    };
  }

  setSessionRuntimeStatus(session_id, 'running');

  return { sessionId: session_id, body, session, lockId };
}

export function releaseResources(sessionId: string, lockId: string, errorMessage?: string): void {
  try {
    releaseSessionLock(sessionId, lockId);
    setSessionRuntimeStatus(sessionId, 'idle', errorMessage);
  } catch { /* best effort */ }
}
