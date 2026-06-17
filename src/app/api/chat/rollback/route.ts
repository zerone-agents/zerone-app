import { NextRequest, NextResponse } from 'next/server';
import { revertSession } from '@zerone-agent/open-agent-sdk';
import { getSession, getMessageCountAfter, getMessageSdkIdByRowid, truncateMessagesAfterPreservingSdkSession, updateSdkSessionId } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { sessionId, rowid, dryRun } = body;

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

    const userRow = db.prepare(
      'SELECT content FROM messages WHERE session_id = ? AND rowid = ?'
    ).get(sessionId, rowid) as { content: string | null } | undefined;

    const keepUpToRowid = rowid - 1;
    const deletedCount = getMessageCountAfter(sessionId, keepUpToRowid);

    if (dryRun) {
      return NextResponse.json({
        success: true,
        deletedCount,
        promptToRestore: userRow?.content ?? null,
      });
    }

    const now = new Date().toISOString().replace('T', ' ').split('.')[0];
    const activeLock = db.prepare(
      "SELECT 1 FROM session_runtime_locks WHERE session_id = ? AND expires_at > ? LIMIT 1"
    ).get(sessionId, now);

    if (activeLock) {
      return NextResponse.json(
        { success: false, error: 'Session is currently running, cannot rollback' },
        { status: 409 },
      );
    }

    const sdkSessionId = session.sdk_session_id;
    const sdkMessageId = getMessageSdkIdByRowid(rowid);
    let changedFiles: string[] = [];
    let revertSkipped = false;

    if (sdkSessionId && sdkMessageId) {
      try {
        const cwd = session.sdk_cwd || session.working_directory || session.workspace_directory;
        const result = await revertSession(sdkSessionId, sdkMessageId, { cwd: cwd || undefined });
        changedFiles = result.changedFiles;
        console.log('[rollback] SDK revert succeeded', {
          sdkSessionId, sdkMessageId, changedFiles: changedFiles.length, hasDiff: !!result.diff,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('auto-compaction') || msg.includes('summarized')) {
          return NextResponse.json(
            { success: false, error: '该消息已被压缩，无法回退' },
            { status: 409 },
          );
        }
        console.warn('[rollback] SDK revert failed, falling back to DB-only truncation', msg);
        revertSkipped = true;
      }
    } else {
      revertSkipped = true;
    }

    const deleted = truncateMessagesAfterPreservingSdkSession(sessionId, keepUpToRowid);

    if (revertSkipped && sdkSessionId) {
      updateSdkSessionId(sessionId, '');
    }

    return NextResponse.json({
      success: true,
      deletedCount: deleted,
      changedFiles,
      revertSkipped,
      promptToRestore: userRow?.content ?? null,
    });
  } catch (error) {
    console.error('[rollback] Failed:', error);
    return NextResponse.json(
      { success: false, error: String(error) },
      { status: 500 },
    );
  }
}
