import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { createAgent } from '@zerone-agent/open-agent-sdk';
import type { AgentOptions } from '@zerone-agent/open-agent-sdk';
import { getSession, acquireSessionLock, releaseSessionLock, setSessionRuntimeStatus, addMessage } from '@/lib/db';
import { resolveForClaudeCode } from '@/lib/provider-resolver';
import { collectStreamResponse } from '../_stream-collector';
import type { SSEEvent } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function formatSSE(event: SSEEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export async function POST(request: NextRequest) {
  let lockId: string | undefined;
  let sessionId: string | undefined;

  try {
    const body = await request.json();
    sessionId = body.sessionId;
    const displayMessage = body.displayMessage as string | undefined;

    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });
    }

    const session = getSession(sessionId);
    if (!session) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    if (!session.sdk_session_id) {
      return NextResponse.json({ error: 'NO_SDK_SESSION', compacted: false }, { status: 400 });
    }

    lockId = crypto.randomBytes(8).toString('hex');
    const lockAcquired = acquireSessionLock(sessionId, lockId, `compact-${process.pid}`, 600);
    if (!lockAcquired) {
      return NextResponse.json(
        { error: 'Session is busy processing another request', code: 'SESSION_BUSY' },
        { status: 409 },
      );
    }

    setSessionRuntimeStatus(sessionId, 'compacting');

    if (displayMessage) {
      addMessage(sessionId, 'user', displayMessage);
    }

    const resolved = resolveForClaudeCode(undefined, {
      providerId: session.provider_id || undefined,
      sessionProviderId: session.provider_id || undefined,
      model: session.model || undefined,
      sessionModel: session.model || undefined,
    });

    const cwd = session.sdk_cwd || session.working_directory || undefined;
    const currentModel = session.model || resolved.model;
    const catalogEntry = resolved.availableModels.find((m) => m.modelId === currentModel);

    const agentOptions: AgentOptions & { contextWindow?: number } = {
      cwd,
      apiKey: resolved.provider?.api_key ?? undefined,
      baseURL: resolved.provider?.base_url ?? undefined,
      apiType: resolved.apiType,
      model: currentModel,
      contextWindow: catalogEntry?.contextWindow,
      resume: session.sdk_session_id,
      permissionMode: 'bypassPermissions',
    };

    const agent = createAgent(agentOptions);

    const stream = new ReadableStream<string>({
      async start(controller) {
        try {
          for await (const msg of agent.compactStream()) {
            controller.enqueue(
              formatSSE({
                type: 'compact',
                data: JSON.stringify({
                  phase: msg.phase,
                  text: msg.text,
                  summary: msg.summary,
                }),
              }),
            );
          }
          controller.enqueue(formatSSE({ type: 'done', data: '' }));
        } catch (err) {
          console.error('[compact] Stream error:', err);
          try {
            controller.enqueue(formatSSE({ type: 'error', data: String(err) }));
          } catch {
            // controller already closed
          }
        } finally {
          try { agent.close(); } catch { /* best effort */ }
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });

    const [streamForClient, streamForCollect] = stream.tee();

    collectStreamResponse(
      streamForCollect,
      sessionId,
      {},
      () => {
        if (lockId) {
          releaseSessionLock(sessionId!, lockId);
          setSessionRuntimeStatus(sessionId!, 'idle');
        }
      },
    );

    return new Response(streamForClient, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  } catch (error) {
    console.error('[compact] Failed:', error);
    if (lockId && sessionId) {
      releaseSessionLock(sessionId, lockId);
      setSessionRuntimeStatus(sessionId, 'idle');
    }
    return NextResponse.json(
      { error: String(error) },
      { status: 500 },
    );
  }
}
