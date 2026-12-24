import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { isCloudDirectory } from '@/lib/skill-installation';
import { getCloudSkill, wasCloudSkillUninstalled } from '@/lib/db/cloud-skills';

export async function GET(request: NextRequest) {
  const name = request.nextUrl.searchParams.get('name');
  if (!name) {
    return NextResponse.json({ error: 'name is required' }, { status: 400 });
  }

  const skillDir = path.join(os.homedir(), '.zerone', 'skills', name);
  const skillMd = path.join(skillDir, 'SKILL.md');
  const record = getCloudSkill(name);
  const installed = record ? isCloudDirectory(record) : fs.existsSync(skillMd);

  return NextResponse.json({ installed, uninstalled: wasCloudSkillUninstalled(name), hash: installed ? record?.fileHash ?? null : null });
}
