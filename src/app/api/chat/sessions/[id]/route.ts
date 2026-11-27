import { NextRequest } from 'next/server';
import { getSession, updateSessionWorkingDirectory, restoreSessionWorkspace, updateSessionTitle, updateSessionMode, updateSessionModel, updateSessionModelSelectionId, updateSessionEffort, updateSessionProviderId, updateSessionPermissionProfile, updateSessionPinned, updateSessionAgentId, updateSessionStatus, updateSessionHidden, updateLastConversationConfigFromSession } from '@/lib/db';
import { autoApprovePendingForSession } from '@/lib/bridge/permission-broker';
import { purgeArchivedSession } from '@/lib/session-purge';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const session = getSession(id);
    if (!session) {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }
    return Response.json({ session });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to get session';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const session = getSession(id);
    if (!session) {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }

    const body = await request.json();
    // Body mutations and SDK identity changes belong to the SessionStore runtime.
    // Reject obsolete fields before applying any otherwise valid metadata update.
    if (['clear_messages', 'sdk_session_id', 'cron_prompt'].some(key => Object.hasOwn(body, key))) {
      return Response.json({ error: 'Legacy message mutation fields are no longer supported' }, { status: 400 });
    }

    if (body.working_directory && session.is_user_bound) {
      return Response.json(
        { error: 'The primary working directory cannot be changed after it has been bound to a session' },
        { status: 409 },
      );
    }
    if (body.working_directory) {
      updateSessionWorkingDirectory(id, body.working_directory);
    }
    if (body.title) {
      updateSessionTitle(id, body.title);
    }
    if (body.mode) {
      updateSessionMode(id, body.mode);
    }
    if (body.model !== undefined) {
      updateSessionModel(id, body.model);
    }
    if (body.model_selection_id !== undefined) {
      updateSessionModelSelectionId(id, body.model_selection_id);
    }
    if (body.effort !== undefined) {
      if (typeof body.effort !== 'string') {
        return Response.json({ error: 'effort must be a string' }, { status: 400 });
      }
      if (body.effort !== (session.effort || '')) {
        updateSessionEffort(id, body.effort);
      }
    }
    if (body.provider_id !== undefined) {
      updateSessionProviderId(id, body.provider_id);
    }
    if (body.permission_profile !== undefined) {
      if (body.permission_profile !== 'default' && body.permission_profile !== 'relaxed' && body.permission_profile !== 'full_access') {
        return Response.json({ error: 'permission_profile must be "default", "relaxed", or "full_access"' }, { status: 400 });
      }
      // When switching to full_access, auto-approve any pending bridge permissions
      const previousProfile = session.permission_profile || 'default';
      updateSessionPermissionProfile(id, body.permission_profile);
      if (previousProfile !== 'full_access' && body.permission_profile === 'full_access') {
        try {
          autoApprovePendingForSession(id);
        } catch (err) {
          console.warn('[session-api] Failed to auto-approve pending permissions:', err);
        }
      }
    }
    if (body.extra_directories !== undefined) {
      return Response.json({ error: 'Additional working directories are not supported' }, { status: 400 });
    }
    if (body.pinned !== undefined) {
      updateSessionPinned(id, !!body.pinned);
    }
    if (body.agent_id !== undefined) {
      updateSessionAgentId(id, body.agent_id);
    }
    if (body.status !== undefined) {
      if (body.status !== 'active' && body.status !== 'archived') {
        return Response.json({ error: 'status must be "active" or "archived"' }, { status: 400 });
      }
      updateSessionStatus(id, body.status);
    }
    if (body.hidden !== undefined) {
      updateSessionHidden(id, !!body.hidden);
    }
    if (body.restore_workspace === true) {
      restoreSessionWorkspace(id);
    }

    const updatesLastConfig = body.agent_id !== undefined
      || body.provider_id !== undefined
      || body.model_selection_id !== undefined
      || body.model !== undefined
      || body.effort !== undefined
      || body.permission_profile !== undefined;
    if (updatesLastConfig) {
      updateLastConversationConfigFromSession(id);
    }

    const updated = getSession(id);
    return Response.json({ session: updated });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to update session';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const session = getSession(id);
    if (!session) {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }

    if (session.status !== 'archived') {
      return Response.json({ error: 'Only archived sessions can be permanently deleted' }, { status: 409 });
    }

    await purgeArchivedSession(session);
    return Response.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete session';
    return Response.json({ error: message }, { status: 500 });
  }
}
