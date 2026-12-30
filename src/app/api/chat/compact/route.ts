import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSession, acquireSessionLock, releaseSessionLock, setSessionRuntimeStatus } from '@/lib/db';
import { compactAppSession } from '@/lib/session-store/compact';
import { resolveForAgentRuntime } from '@/lib/provider-resolver';
import { getStreamRegistry } from '@/lib/stream-registry';
import { collectCompactStream } from './_collect-compact-stream';
import { createCompactRuntimeStream } from './_compact-event-stream';
import { getDb, StreamGenerationStore } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let lockId: string | undefined;
  let sessionId: string | undefined;

  try {
    const body = await request.json();
    sessionId = body.sessionId;
    const { displayMessage, clientMessageId } = body;

    if ((displayMessage !== undefined && (typeof displayMessage !== 'string' || !displayMessage.trim() || displayMessage.length > 1000))
      || (clientMessageId !== undefined && (typeof clientMessageId !== 'string'
        || !/^compact-command:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientMessageId)
        || displayMessage === undefined))) {
      return NextResponse.json({ error: 'Invalid compact command' }, { status: 400 });
    }
    const command = displayMessage === undefined ? undefined : {
      messageId: clientMessageId ?? `compact-command:${crypto.randomUUID()}`,
      content: displayMessage as string,
    };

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


    const resolved = resolveForAgentRuntime(undefined, {
      providerId: session.provider_id || undefined,
      sessionProviderId: session.provider_id || undefined,
      model: session.model || undefined,
      sessionModel: session.model || undefined,
    });

    const currentModel = session.model || resolved.model;

    const registry = getStreamRegistry();
    const { collectorStream, generation } = registry.register(
      sessionId,
      (abortController,generationId) => createCompactRuntimeStream(compactAppSession(sessionId!,generationId,{
        abortController,
        apiType:resolved.apiType,
        apiKey:resolved.provider?.api_key??undefined,
        baseURL:resolved.provider?.base_url??undefined,
        model:currentModel??'claude-sonnet-4-6',
        cwd:session.working_directory||session.workspace_directory||process.cwd(),
        settingSources:[],
      }, undefined, command)),
      { sdkSessionId: session.sdk_session_id, lifecycle: new StreamGenerationStore(getDb()), originKind: 'compact' },
    );

    collectCompactStream(collectorStream, sessionId, lockId, generation);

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
