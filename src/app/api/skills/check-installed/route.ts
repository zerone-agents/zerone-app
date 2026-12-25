import { NextRequest, NextResponse } from 'next/server';
import { resolveInstalledCloudSkills } from '@/lib/skill-resolver';

export async function GET(request: NextRequest) {
  const name = request.nextUrl.searchParams.get('name');
  if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 });
  const { statusOf } = await resolveInstalledCloudSkills();
  const [status] = statusOf([name]);
  return NextResponse.json(status);
}

export async function POST(request: NextRequest) {
  const names = (await request.json().catch(() => null))?.names;
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string' && name)) {
    return NextResponse.json({ error: 'Invalid skill names' }, { status: 400 });
  }
  const { statusOf } = await resolveInstalledCloudSkills();
  return NextResponse.json({ skills: statusOf([...new Set<string>(names)]) });
}
