import { NextRequest } from 'next/server';
export async function POST(request: NextRequest) {
  try {
    const { skillName } = (await request.json()) as { skillName: string };
    if (!skillName) {
      return Response.json({ error: 'skillName is required' }, { status: 400 });
    }

    // Bindings are evaluated from the current Agent configuration on read.
    return Response.json({ success: true, agentCount: 0 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal error';
    return Response.json({ error: message }, { status: 500 });
  }
}
