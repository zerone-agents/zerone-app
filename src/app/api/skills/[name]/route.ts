import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import { loadSkillsFromFilesystem } from '@zerone-agent/agent-sdk';
import { getZeroneSkillsDir } from '@/lib/skill-scanner';
import { locateSkillInstallation, skillTargetId, type SkillInstallation } from '@/lib/skill-installation';
import { UserSkillRegistry } from '@/lib/skill-resolver';
import {
  getAgentsUsingSkill, getAllCloudSkills, getDb, removeCloudSkill, removeSkillFromAllAgents,
} from '@/lib/db';

type Context = { params: Promise<{ name: string }> };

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
  const entries = declarations.map(({ skill, pkg }) => ({
    name: pkg ?? skill.name,
    installation: locateSkillInstallation(skill.location, !!pkg),
  }));
  const candidates = new Map<string, SkillInstallation>();
  for (const entry of entries) {
    if (entry.name !== name || !entry.installation) continue;
    const id = skillTargetId(entry.installation);
    if (id && (targetId === null || id === targetId)) candidates.set(id, entry.installation);
  }
  if (candidates.size > 1) return 'ambiguous';
  const [match] = candidates;
  if (!match) return;
  const [id, target] = match;
  const isCloud = target.source === 'cloud';
  const key = isCloud ? cloud!.settingKey : name;
  if (oldKey !== null && oldKey !== key) return;
  const keys = new Set<string>();
  if (isCloud) {
    if (key !== name || !localNames.has(name)) keys.add(key);
    if (key === name) for (const alias of aliases.get(name) ?? []) keys.add(alias);
  } else {
    // A local declaration shares one switch across all its copies.
    const outside = new Set<string>();
    for (const entry of entries) {
      if (entry.installation?.source === 'cloud') continue;
      if (entry.installation?.dir === target.dir) keys.add(entry.name);
      else outside.add(entry.name);
    }
    for (const shared of outside) keys.delete(shared);
  }
  const agents = [...new Set([...keys].flatMap(getAgentsUsingSkill))];
  return { ...target, targetId: id, key, keys, agents, isCloud };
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
    if (target === 'ambiguous') return NextResponse.json({ error: 'Select a specific installation' }, { status: 409 });
    if (!target) return NextResponse.json({ error: 'Skill not installed' }, { status: 404 });
    if (skillTargetId(target) !== target.targetId) {
      return NextResponse.json({ error: 'Installation changed' }, { status: 409 });
    }

    fs.rmSync(target.dir, { recursive: true });
    getDb().transaction(() => {
      if (target.isCloud) removeCloudSkill(name, target.keys);
      for (const key of target.keys) removeSkillFromAllAgents(key);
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
    if (target === 'ambiguous') return NextResponse.json({ error: 'Select a specific installation' }, { status: 409 });
    if (!target) return NextResponse.json({ error: 'Skill not installed' }, { status: 404 });
    return NextResponse.json({
      skillName: name, targetId: target.targetId, directory: target.dir, settingKey: target.key, agents: target.agents,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to check skill usage' },
      { status: 500 },
    );
  }
}
