import { NextRequest, NextResponse } from 'next/server';
import { syncCloudSkillTypes, cleanupStaleCloudSkills } from '@/lib/db';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { skills: Array<{ name: string; type: string }> };
    if (!Array.isArray(body.skills)) {
      return NextResponse.json({ error: 'skills array required' }, { status: 400 });
    }
    syncCloudSkillTypes(body.skills);
    cleanupStaleCloudSkills();
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to sync cloud skills' },
      { status: 500 }
    );
  }
}
