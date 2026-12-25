import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import { locateSkillInstallation, skillTargetId, type SkillInstallation } from '@/lib/skill-installation';
import { protectLegacyPreferences } from '@/lib/skill-preferences';
import { discoverSkills } from '@/lib/skill-resolver';
import {
  getAgentsUsingSkill, getAllAgentConfigs, getDb, removeCloudSkill, removeSkillFromAllAgents,
} from '@/lib/db';

type Context = { params: Promise<{ name: string }> };

async function resolveTarget(name: string, request: NextRequest) {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) return;
  const query = request.nextUrl.searchParams;
  const targetId = query.get('targetId');
  const oldKey = query.get('settingKey');
  const inventory = await discoverSkills();
  const { records, localNames, aliases, declarations, packages } = inventory;
  const cloud = records.find(record => record.skillName === name);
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
  const key = isCloud ? packages.get(name)! : name;
  if (oldKey !== null && oldKey !== key) return;
  const keys = new Set<string>();
  let pending: { targetId: string; settingKey: string; names: string[]; explicitKeys: string[] } | undefined;
  if (isCloud) {
    keys.add(key);
    const unsharedBare = cloud!.settingKey === name && !localNames.has(name);
    if (unsharedBare) keys.add(name);
    if (cloud!.settingKey === name || cloud!.legacyPackage) {
      for (const alias of aliases.get(name) ?? []) keys.add(alias);
      pending = {
        targetId: id,
        settingKey: key,
        names: [...inventory.legacyNames.get(name) ?? []],
        explicitKeys: unsharedBare ? [key, name] : [key],
      };
    }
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
  const affected = new Set(entries.filter(entry => entry.installation?.dir === target.dir).map(entry => entry.name));
  const agentIds = new Set([...getAllAgentConfigs().map(agent => agent.id), ...[...keys].flatMap(getAgentsUsingSkill)]);
  const agents = [...agentIds].filter(agentId => inventory.resolve(agentId).rows.some(row =>
    row.effective && (isCloud ? row.settingKey === key : !row.isCloud && affected.has(row.name)
      && locateSkillInstallation(row.filePath, false)?.dir === target.dir)));
  return { ...target, targetId: id, key, keys, pending, agents, isCloud, inventory };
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

    getDb().transaction(() => {
      if (target.isCloud) removeCloudSkill(name, target.keys, target.pending);
      else protectLegacyPreferences(target.inventory, target.keys);
      for (const key of target.keys) removeSkillFromAllAgents(key);
      fs.rmSync(target.dir, { recursive: true });
    }).immediate();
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
