import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getGlobalSkillsDir, getZeroneSkillsDir } from '@/lib/skill-scanner';
import {
  getAgentsUsingSkill, getCloudSkill, getDb, removeCloudSkill,
  removeSkillFromAllAgents, separateCloudSkillSetting,
} from '@/lib/db';

type Context = { params: Promise<{ name: string }> };

// GET and DELETE must resolve the same on-disk installation. A cloud metadata
// row alone can be left over from a previous uninstall.
function resolveTarget(name: string, requestedKey: string | null) {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) return;
  const localDir = path.join(getGlobalSkillsDir(), name);
  const zeroneDir = path.join(getZeroneSkillsDir(), name);
  const local = fs.existsSync(localDir);
  const zerone = fs.existsSync(zeroneDir);
  const cloud = getCloudSkill(name);
  if (cloud && zerone) {
    const key = local && cloud.settingKey === name ? separateCloudSkillSetting(name) : cloud.settingKey;
    if (!requestedKey || requestedKey === key) return { dir: zeroneDir, key, cloud: true };
  }
  if (requestedKey && requestedKey !== name) return;
  if (local) return { dir: localDir, key: name, cloud: false };
  if (zerone && !cloud) return { dir: zeroneDir, key: name, cloud: false };
}

export async function DELETE(request: NextRequest, { params }: Context) {
  try {
    const { name } = await params;
    const target = resolveTarget(name, request.nextUrl.searchParams.get('settingKey'));
    if (!target) return NextResponse.json({ error: 'Skill not installed' }, { status: 404 });

    const agents = getAgentsUsingSkill(target.key);
    fs.rmSync(target.dir, { recursive: true });
    getDb().transaction(() => {
      removeSkillFromAllAgents(target.key);
      if (target.cloud) removeCloudSkill(name);
    })();
    return NextResponse.json({ success: true, skillName: name, removedFromAgents: agents });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to uninstall skill' },
      { status: 500 },
    );
  }
}

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { name } = await params;
    const target = resolveTarget(name, request.nextUrl.searchParams.get('settingKey'));
    if (!target) return NextResponse.json({ error: 'Skill not installed' }, { status: 404 });
    return NextResponse.json({
      skillName: name, settingKey: target.key, agents: getAgentsUsingSkill(target.key),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to check skill usage' },
      { status: 500 },
    );
  }
}
