import { NextRequest, NextResponse } from 'next/server';
import { syncAgentSkills } from '@/lib/db';

export async function POST(request: NextRequest) {
  try {
    const { agentId, skillNames } = (await request.json()) as {
      agentId: string;
      skillNames: string[];
    };
    if (!agentId || !Array.isArray(skillNames)) {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
    }
    syncAgentSkills(agentId, skillNames);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to sync skills' },
      { status: 500 }
    );
  }
}
