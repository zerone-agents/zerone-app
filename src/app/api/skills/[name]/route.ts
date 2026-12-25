import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'node:path';
import { isCloudDirectory, locateSkillInstallation, skillTargetId, type SkillInstallation } from '@/lib/skill-installation';
import { protectLegacyPreferences } from '@/lib/skill-preferences';
import { resolveSkillSnapshot } from '@/lib/skill-resolver';
import { getZeroneSkillsDir } from '@/lib/skill-scanner';
import { resolveManagedRootPath } from '@/lib/managed-skill-storage';
import {
  clearObservedLegacyDeclarations, getActiveManagedSkill, getAgentsUsingSkill, getAllAgentConfigs, getDb,
  removeCloudSkill, removeSkillFromAllAgents, uninstallManagedSkill,
} from '@/lib/db';

type Context = { params: Promise<{ name: string }> };

function collectDeclarationFiles(dir: string, files = new Set<string>()): Set<string> {
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return files;
  for (const entry of fs.readdirSync(dir)) {
    const file = path.join(dir, entry);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) collectDeclarationFiles(file, files);
    else if (entry.toLowerCase() === 'skill.md') files.add(path.resolve(file));
  }
  return files;
}

async function resolveTarget(name: string, request: NextRequest) {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) return;
  const query = request.nextUrl.searchParams;
  const targetId = query.get('targetId');
  const oldKey = query.get('settingKey');
  const snapshot = await resolveSkillSnapshot({ purpose: 'uninstall-preview' });
  const { inventory } = snapshot;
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
  if (cloud && !cloud.packageId && isCloudDirectory(cloud)) {
    const installation: SkillInstallation = { dir: path.join(getZeroneSkillsDir(), name), source: 'cloud' };
    const id = skillTargetId(installation);
    if (id && (targetId === null || id === targetId)) candidates.set(id, installation);
  }
  if (cloud?.packageId && cloud.activeVersionId) {
    const managed = getActiveManagedSkill(name);
    const root = managed ? resolveManagedRootPath(managed.version.rootPath) : undefined;
    if (root) {
      const installation: SkillInstallation = { dir: root, source: 'managed' };
      const id = skillTargetId(installation);
      if (id && (targetId === null || id === targetId)) candidates.set(id, installation);
    }
  }
  if (candidates.size > 1) return 'ambiguous';
  const [match] = candidates;
  if (!match) return;
  const [id, target] = match;
  const managed = target.source === 'managed';
  const isCloud = target.source === 'cloud' || managed;
  const key = isCloud ? packages.get(name)! : name;
  if (oldKey !== null && oldKey !== key) return;
  const keys = new Set<string>();
  let pending: { targetId: string; settingKey: string; names: string[]; explicitKeys: string[]; complete: boolean } | undefined;
  if (isCloud) {
    keys.add(key);
    if (!managed) {
      const unsharedBare = cloud!.settingKey === name && !localNames.has(name);
      if (unsharedBare) keys.add(name);
      if (cloud!.settingKey === name || cloud!.legacyPackage) {
        for (const alias of aliases.get(name) ?? []) keys.add(alias);
        const discoveredFiles = new Set(
          declarations
            .filter(entry => entry.pkg === name && entry.skill.location)
            .map(entry => path.resolve(entry.skill.location!)),
        );
        const declarationFiles = collectDeclarationFiles(target.dir);
        const complete = discoveredFiles.size > 0
          && declarationFiles.size === discoveredFiles.size
          && [...declarationFiles].every(file => discoveredFiles.has(file));
        pending = {
          targetId: id,
          settingKey: key,
          names: [...inventory.legacyNames.get(name) ?? []],
          explicitKeys: unsharedBare ? [key, name] : [key],
          complete,
        };
      }
    }
  } else {
    // A local declaration shares one switch across all its copies.
    const outside = new Set<string>();
    for (const entry of entries) {
      if (entry.installation?.source === 'cloud' || entry.installation?.source === 'managed') continue;
      if (entry.installation?.dir === target.dir) keys.add(entry.name);
      else outside.add(entry.name);
    }
    for (const shared of outside) keys.delete(shared);
  }
  const affected = new Set(entries.filter(entry => entry.installation?.dir === target.dir).map(entry => entry.name));
  const targetDeclarations = [...new Set(
    declarations
      .filter(({ skill, pkg }) => (isCloud ? pkg === name : !pkg && locateSkillInstallation(skill.location, false)?.dir === target.dir))
      .map(({ skill }) => skill.name),
  )].sort();
  const agentIds = new Set([...getAllAgentConfigs().map(agent => agent.id), ...[...keys].flatMap(getAgentsUsingSkill)]);
  const agents = [...agentIds].filter(agentId => snapshot.resolveAgent(agentId).rows.some(row =>
    row.effective && (isCloud ? row.settingKey === key : !row.isCloud && affected.has(row.name)
      && locateSkillInstallation(row.filePath, false)?.dir === target.dir)));
  return { ...target, targetId: id, key, keys, pending, declarations: targetDeclarations, agents, isCloud, inventory };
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

    const managed = target.source === 'managed';
    getDb().transaction(() => {
      if (managed) {
        if (!uninstallManagedSkill(name)) throw new Error('Installation changed');
        return;
      }
      if (target.isCloud) removeCloudSkill(name, target.keys, target.pending);
      else protectLegacyPreferences(target.inventory, target.keys);
      for (const key of target.keys) removeSkillFromAllAgents(key);
      fs.rmSync(target.dir, { recursive: true });
    }).immediate();
    if (!managed && target.isCloud && target.pending) {
      clearObservedLegacyDeclarations(getDb(), target.pending.targetId);
    }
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
      skillName: name, targetId: target.targetId, directory: target.dir, settingKey: target.key,
      declarations: target.declarations, agents: target.agents,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to check skill usage' },
      { status: 500 },
    );
  }
}
