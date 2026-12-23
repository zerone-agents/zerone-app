import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { loadSkillsFromFilesystem } from '@zerone-agent/agent-sdk';
import { getGlobalSkillsDir, getZeroneSkillsDir } from '@/lib/skill-scanner';
import { UserSkillRegistry } from '@/lib/skill-resolver';
import {
  getAgentsUsingSkill, getAllCloudSkills, getDb, removeCloudSkill, removeSkillFromAllAgents,
} from '@/lib/db';

type Context = { params: Promise<{ name: string }> };

// A setting can move during migration. Pin confirmation to the source and
// filesystem identity instead, including when the directory gets replaced.
function installation(dir: string, source: 'cloud' | 'global' | 'zerone') {
  const stat = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
  if (!stat || (!stat.isDirectory() && !stat.isSymbolicLink())) return;
  const targetId = JSON.stringify([source, path.basename(dir), String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]);
  return { dir, source, targetId };
}

async function resolveTarget(name: string, request: NextRequest) {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) return;
  const query = request.nextUrl.searchParams;
  const targetId = query.get('targetId');
  const oldKey = query.get('settingKey');
  const registry = new UserSkillRegistry();
  await loadSkillsFromFilesystem(process.cwd(), ['user'], { extraUserSkillDirs: [getZeroneSkillsDir()] }, registry);
  const records = getAllCloudSkills();
  const cloud = records.find(record => record.skillName === name);
  const { localNames, aliases, declarations } = registry.inspectInstallations(records);
  const global = installation(path.join(getGlobalSkillsDir(), name), 'global');
  const extra = installation(path.join(getZeroneSkillsDir(), name), cloud ? 'cloud' : 'zerone');
  const candidates = cloud ? [extra, global] : [global, extra];
  const target = targetId !== null
    ? candidates.find(item => item?.targetId === targetId)
    : candidates.find(item => item !== undefined);
  if (!target) return;

  const isCloud = target.source === 'cloud';
  const key = isCloud ? cloud!.settingKey : name;
  if (oldKey !== null && oldKey !== key) return;
  const keys = new Set<string>();
  if (isCloud) {
    // A shared legacy bare key belongs to the surviving local installation.
    if (key !== name || !localNames.has(name)) keys.add(key);
    if (key === name) for (const alias of aliases.get(name) ?? []) keys.add(alias);
  } else {
    // The directory name and the local declaration need not match.
    for (const { skill, pkg } of declarations) {
      if (!pkg && skill.location?.startsWith(target.dir + path.sep)) keys.add(skill.name);
    }
    if (!keys.size) keys.add(name);
  }
  const agents = [...new Set([...keys].flatMap(getAgentsUsingSkill))];
  return { ...target, key, keys, agents, isCloud };
}

export async function DELETE(request: NextRequest, { params }: Context) {
  try {
    const { name } = await params;
    const query = request.nextUrl.searchParams;
    // Old bare-name confirmations cannot distinguish a local installation
    // from an upgraded cloud package. Require a fresh preview in this case.
    if (!query.has('targetId') && query.get('settingKey') === name) {
      return NextResponse.json({ error: 'Refresh uninstall preview' }, { status: 409 });
    }
    const target = await resolveTarget(name, request);
    if (!target) return NextResponse.json({ error: 'Skill not installed' }, { status: 404 });
    if (installation(target.dir, target.source)?.targetId !== target.targetId) {
      return NextResponse.json({ error: 'Installation changed' }, { status: 409 });
    }

    fs.rmSync(target.dir, { recursive: true });
    getDb().transaction(() => {
      for (const key of target.keys) removeSkillFromAllAgents(key);
      if (target.isCloud) removeCloudSkill(name);
    })();
    return NextResponse.json({ success: true, skillName: name, removedFromAgents: target.agents });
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
    const target = await resolveTarget(name, request);
    if (!target) return NextResponse.json({ error: 'Skill not installed' }, { status: 404 });
    return NextResponse.json({
      skillName: name, targetId: target.targetId, settingKey: target.key, agents: target.agents,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to check skill usage' },
      { status: 500 },
    );
  }
}
