import { NextRequest, NextResponse } from 'next/server';
import { getSession, createSession, updateSdkSessionId, updateSessionExtraDirectories } from '@/lib/db';
import { getMessageSdkIdByRowid, copyMessagesToSession } from '@/lib/db/messages';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { sessionId, rowid } = body;

    if (!sessionId || !rowid) {
      return NextResponse.json(
        { success: false, error: 'sessionId and rowid are required' },
        { status: 400 },
      );
    }

    const session = getSession(sessionId);
    if (!session) {
      return NextResponse.json(
        { success: false, error: 'Session not found' },
        { status: 404 },
      );
    }

    const { getDb } = await import('@/lib/db');
    const db = getDb();

    const now = new Date().toISOString().replace('T', ' ').split('.')[0];
    const activeLock = db.prepare(
      "SELECT 1 FROM session_runtime_locks WHERE session_id = ? AND expires_at > ? LIMIT 1"
    ).get(sessionId, now);

    if (activeLock) {
      return NextResponse.json(
        { success: false, error: 'Session is currently running, cannot fork' },
        { status: 409 },
      );
    }

    const sdkSessionId = session.sdk_session_id;
    const sdkMessageId = getMessageSdkIdByRowid(rowid);
    let sdkForked = false;
    let forkedId: string | null = null;

    if (sdkSessionId && sdkMessageId) {
      try {
        const { forkSession } = await import('@zerone-agent/open-agent-sdk');
        forkedId = await forkSession(
          { sessionId: sdkSessionId, messageId: sdkMessageId },
          undefined,
          { preserveIds: true },
        );
        sdkForked = !!forkedId;
        if (sdkForked) {
          console.log('[fork] SDK fork succeeded', { sdkSessionId, sdkMessageId, forkedId });
        }
      } catch (err) {
        console.warn('[fork] SDK fork failed, falling back to DB-only copy', err instanceof Error ? err.message : String(err));
      }
    }

    const newSession = createSession(
      `${session.title} (Fork)`,
      session.model,
      session.system_prompt,
      session.working_directory,
      session.mode,
      session.provider_id,
      session.permission_profile,
      session.agent_id,
    );

    if (sdkForked && forkedId) {
      updateSdkSessionId(newSession.id, forkedId);
    }

    if (session.extra_directories && session.extra_directories.length > 0) {
      updateSessionExtraDirectories(newSession.id, session.extra_directories);
    }

    const copiedCount = copyMessagesToSession(sessionId, newSession.id, rowid);

    return NextResponse.json({
      success: true,
      newSessionId: newSession.id,
      copiedCount,
      sdkForked,
    });
  } catch (error) {
    console.error('[fork] Failed:', error);
    return NextResponse.json(
      { success: false, error: String(error) },
      { status: 500 },
    );
  }
}
