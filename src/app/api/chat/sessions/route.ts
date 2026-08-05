import { NextRequest } from 'next/server';
import fs from 'fs/promises';
import { getAllSessions, getActiveSessions, getArchivedSessions, getArchivedSessionsCount, createSession, deleteAllSessions } from '@/lib/db';
import type { CreateSessionRequest, SessionsResponse, SessionResponse } from '@/types';

export async function GET(request: NextRequest) {
  try {
    const status = request.nextUrl.searchParams.get('status');
    const limit = Number(request.nextUrl.searchParams.get('limit'));
    const offset = Number(request.nextUrl.searchParams.get('offset'));
    if (status === 'archived' && Number.isFinite(limit) && limit > 0) {
      return Response.json({
        sessions: getArchivedSessions(limit, Number.isFinite(offset) && offset >= 0 ? offset : 0),
        total: getArchivedSessionsCount(),
      });
    }
    const sessions = status === 'active' ? getActiveSessions() : status === 'archived' ? getArchivedSessions() : getAllSessions();
    const response: SessionsResponse = { sessions };
    return Response.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.stack || error.message : String(error);
    console.error('[GET /api/chat/sessions] Error:', message);
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body: CreateSessionRequest = await request.json();

    if (body.working_directory && body.working_directory !== '__no_project') {
      try {
        await fs.access(body.working_directory);
      } catch {
        return Response.json(
          { error: 'Directory does not exist', code: 'INVALID_DIRECTORY', path: body.working_directory },
          { status: 400 },
        );
      }
    }

    const session = createSession(
      body.title,
      body.model,
      body.system_prompt,
      body.working_directory,
      body.mode,
      body.provider_id,
      body.permission_profile,
      body.agent_id,
      body.hidden,
      body.model_selection_id,
      body.effort,
      true,
    );
    const response: SessionResponse = { session };
    return Response.json(response, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.stack || error.message : String(error);
    console.error('[POST /api/chat/sessions] Error:', message);
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    const count = deleteAllSessions();
    return Response.json({ deleted: count });
  } catch (error) {
    const message = error instanceof Error ? error.stack || error.message : String(error);
    console.error('[DELETE /api/chat/sessions] Error:', message);
    return Response.json({ error: message }, { status: 500 });
  }
}
