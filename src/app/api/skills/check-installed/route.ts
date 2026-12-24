import { NextRequest, NextResponse } from 'next/server';
import { discoverZeronePackages } from '@/lib/skill-discovery';
import { cloudDirectoryState, readSkillVersion } from '@/lib/skill-installation';
import { getCloudSkill, wasCloudSkillUninstalled } from '@/lib/db/cloud-skills';

async function inventory(names: string[]) {
  const packages = await discoverZeronePackages();
  return names.map(name => {
    const record = getCloudSkill(name);
    const state = record && cloudDirectoryState(record);
    const installed = packages.has(name) && (!record || state === 'owned' || state === 'legacy');
    return {
      name, installed, uninstalled: wasCloudSkillUninstalled(name),
      hash: installed ? record?.fileHash ?? null : null,
      version: state === 'owned' && !record?.fileHash ? readSkillVersion(name) : undefined,
    };
  });
}

export async function GET(request: NextRequest) {
  const name = request.nextUrl.searchParams.get('name');
  if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 });
  const [status] = await inventory([name]);
  return NextResponse.json(status);
}

export async function POST(request: NextRequest) {
  const names = (await request.json().catch(() => null))?.names;
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string' && name)) {
    return NextResponse.json({ error: 'Invalid skill names' }, { status: 400 });
  }
  return NextResponse.json({ skills: await inventory([...new Set<string>(names)]) });
}
