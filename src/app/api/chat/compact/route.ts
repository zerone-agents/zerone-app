import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import {
  compactConversationStream,
  createAutoCompactState,
  createProvider,
  loadSession,
  saveSession,
  SessionData,
} from '@zerone-agent/agent-sdk';
import { getSession, acquireSessionLock, releaseSessionLock, setSessionRuntimeStatus, addMessage } from '@/lib/db';
import { resolveForAgentRuntime } from '@/lib/provider-resolver';
import { getStreamRegistry } from '@/lib/stream-registry';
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

    const sdkSession = await loadSession(session.sdk_session_id);
    if (!sdkSession) {
      if (lockId) {
        releaseSessionLock(sessionId, lockId);
        setSessionRuntimeStatus(sessionId, 'idle');
      }
      return NextResponse.json({ error: 'SDK session not found', compacted: false }, { status: 404 });
    }

    const provider = createProvider(resolved.apiType, {
      apiKey: resolved.provider?.api_key ?? undefined,
      baseURL: resolved.provider?.base_url ?? undefined,
    });

    const stream = new ReadableStream<string>({
      async start(controller) {
        try {
          const generator = compactConversationStream(
            provider,
            currentModel ?? 'claude-sonnet-4-6',
            sdkSession.messages,
            createAutoCompactState(),
          );

          let compactResult: SessionData['messages'] | undefined;
          let summary: string | undefined;
          let done = false;
          while (!done) {
            const next = await generator.next();
            if (next.done) {
              compactResult = next.value.compactedMessages;
              summary = next.value.summary;
              done = true;
              break;
            }
            const msg = next.value;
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

          if (compactResult) {
            await saveSession(session.sdk_session_id, compactResult, {
              ...sdkSession.metadata,
              summary,
              messageCount: compactResult.length,
            });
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
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });

    const registry = getStreamRegistry();
    const { collectorStream } = registry.register(
      sessionId,
      () => stream,
      { sdkSessionId: session.sdk_session_id },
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
