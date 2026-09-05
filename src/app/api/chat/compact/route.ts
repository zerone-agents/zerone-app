import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import {
  compactSessionStream,
  createProvider,
} from '@zerone-agent/agent-sdk';
import { getSession, acquireSessionLock, releaseSessionLock, setSessionRuntimeStatus, addMessage } from '@/lib/db';
import { resolveForAgentRuntime } from '@/lib/provider-resolver';
import { getStreamRegistry } from '@/lib/stream-registry';
import { collectStreamResponse } from '../_stream-collector';
import type { AgentRuntimeEvent } from '@/types';
import { getDb, StreamGenerationStore } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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
      return NextResponse.json(
        { error: 'NO_SDK_SESSION', code: 'compact.noHistory', compacted: false },
        { status: 400 },
      );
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

    const resolved = resolveForAgentRuntime(undefined, {
      providerId: session.provider_id || undefined,
      sessionProviderId: session.provider_id || undefined,
      model: session.model || undefined,
      sessionModel: session.model || undefined,
    });

    const currentModel = session.model || resolved.model;

    const provider = createProvider(resolved.apiType, {
      apiKey: resolved.provider?.api_key ?? undefined,
      baseURL: resolved.provider?.base_url ?? undefined,
    });

    const stream = new ReadableStream<AgentRuntimeEvent>({
      async start(controller) {
        const generator = compactSessionStream({
          sessionId: session.sdk_session_id!,
          provider,
          model: currentModel ?? 'claude-sonnet-4-6',
        });
        try {
          while (true) {
            const next = await generator.next();
            if (next.done) {
              break;
            }
            const msg = next.value;
            controller.enqueue({
              type: 'compact',
              data: JSON.stringify({
                phase: msg.phase,
                text: msg.text,
                summary: msg.summary,
              }),
            });
          }

          controller.enqueue({ type: 'done', data: '' });
        } catch (err) {
          console.error('[compact] Stream error:', err);
          try {
            controller.enqueue({ type: 'error', data: String(err) });
          } catch {
            // controller already closed
          }
        } finally {
          await generator.return(undefined as never).catch(() => {});
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });

    const registry = getStreamRegistry();
    const { collectorStream, generation } = registry.register(
      sessionId,
      () => stream,
      { sdkSessionId: session.sdk_session_id, lifecycle: new StreamGenerationStore(getDb()) },
    );

    collectStreamResponse(
      collectorStream,
      sessionId,
      {},
      () => {
        if (lockId) {
          releaseSessionLock(sessionId!, lockId);
          setSessionRuntimeStatus(sessionId!, 'idle');
        }
      },
      generation,
    );

    return NextResponse.json({ sessionId, started: true });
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
