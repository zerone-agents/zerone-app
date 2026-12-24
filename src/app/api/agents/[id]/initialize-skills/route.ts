import { NextRequest, NextResponse } from 'next/server';
import { getAgentConfig } from '@/lib/db';

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: agentId } = await params;
    const agentConfig = getAgentConfig(agentId);
    if (!agentConfig) {
      return NextResponse.json({ error: 'Agent configuration not found' }, { status: 404 });
    }

    // Compatibility endpoint. Activation persists bindings, never preferences.
    return NextResponse.json({ success: true, initialized: 0 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to initialize agent skills' },
      { status: 500 },
    );
  }
}
