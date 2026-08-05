import { getLastConversationConfig, setLastConversationConfig } from '@/lib/db';
import type {
  LastConversationConfigInput,
} from '@/lib/db/last-conversation-config';
import type { LastConversationConfigResponse, PermissionProfile } from '@/types';

function isPermissionProfile(value: unknown): value is PermissionProfile {
  return value === 'default' || value === 'relaxed' || value === 'full_access';
}

export async function GET() {
  try {
    const response: LastConversationConfigResponse = {
      config: getLastConversationConfig(),
    };
    return Response.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[GET /api/chat/last-config] Error:', message);
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const body = await request.json() as Partial<LastConversationConfigInput>;
    if (
      typeof body.agentId !== 'string' || !body.agentId
      || typeof body.providerId !== 'string'
      || typeof body.modelSelectionId !== 'string'
      || typeof body.model !== 'string'
      || typeof body.effort !== 'string'
      || !isPermissionProfile(body.permissionProfile)
    ) {
      return Response.json({ error: 'Invalid last conversation configuration' }, { status: 400 });
    }

    setLastConversationConfig(body as LastConversationConfigInput);
    const response: LastConversationConfigResponse = {
      config: getLastConversationConfig(),
    };
    return Response.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[PUT /api/chat/last-config] Error:', message);
    return Response.json({ error: message }, { status: 500 });
  }
}
