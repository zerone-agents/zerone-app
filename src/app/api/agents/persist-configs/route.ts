import { NextRequest } from 'next/server';
import { saveAgentConfigs } from '@/lib/db';

export async function POST(request: NextRequest) {
  try {
    const { agents } = (await request.json()) as {
      agents: Array<{ id: string; config: unknown; subagents?: string[] }>;
    };
    if (!Array.isArray(agents)) {
      return Response.json({ error: 'agents must be an array' }, { status: 400 });
    }
    saveAgentConfigs(agents);
    console.log('[agents/persist-configs] Saved', agents.length, 'agent configs');
    return Response.json({ success: true, count: agents.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal error';
    return Response.json({ error: message }, { status: 500 });
  }
}
