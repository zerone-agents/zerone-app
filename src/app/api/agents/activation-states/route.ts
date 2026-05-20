import { NextRequest } from 'next/server';
import { getAllAgentActivationStates, setAgentActivationState } from '@/lib/db';

export async function GET() {
  const states = getAllAgentActivationStates();
  return Response.json({ states });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { agentId?: unknown; isActive?: unknown };
    if (typeof body.agentId !== 'string' || body.agentId.length === 0) {
      return Response.json({ error: 'agentId must be a non-empty string' }, { status: 400 });
    }
    if (typeof body.isActive !== 'boolean') {
      return Response.json({ error: 'isActive must be a boolean' }, { status: 400 });
    }
    setAgentActivationState(body.agentId, body.isActive);
    return Response.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal error';
    return Response.json({ error: message }, { status: 500 });
  }
}
