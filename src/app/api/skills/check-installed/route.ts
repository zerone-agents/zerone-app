import { NextRequest, NextResponse } from 'next/server';
import { discoverZeronePackages } from '@/lib/skill-discovery';
import { isCloudDirectory } from '@/lib/skill-installation';
import { getCloudSkill, wasCloudSkillUninstalled } from '@/lib/db/cloud-skills';

export async function GET(request: NextRequest) {
  const name = request.nextUrl.searchParams.get('name');
  if (!name) {
    return NextResponse.json({ error: 'name is required' }, { status: 400 });
  }

  const packages = await discoverZeronePackages();
  const record = getCloudSkill(name);
  const installed = packages.has(name) && (!record || isCloudDirectory(record));

  return NextResponse.json({ installed, uninstalled: wasCloudSkillUninstalled(name), hash: installed ? record?.fileHash ?? null : null });
}
