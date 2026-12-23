import { readFile } from 'fs/promises';
import path from 'path';
import { loadSkillsFromFilesystem, SkillRegistry } from '@zerone-agent/agent-sdk';
import { getAgentSkills, getAllCloudSkills } from '@/lib/db';
import { getZeroneSkillsDir } from '@/lib/skill-scanner';

export interface ResolvedSkill {
  name: string;
  description: string;
  source: 'cloud' | 'zerone' | 'global';
  enabled: boolean;
  hasDbRecord: boolean;
  content?: string;
  filePath?: string;
}

export interface ResolveSkillsOptions {
  agentId?: string;
  enabledOnly?: boolean;
  includeContent?: boolean;
  /** Additional user-level directories. Primarily useful for isolated callers and tests. */
  extraUserSkillDirs?: string[];
}

export const DISABLED_SKILL_SENTINEL = '__zerone_no_enabled_skills__';

export function toAvailableSkills(enabledSkillNames: string[]): string[] {
  return enabledSkillNames.length > 0 ? enabledSkillNames : [DISABLED_SKILL_SENTINEL];
}

// Cloud installs are keyed by their top-level directory, even when the
// package contains a nested SKILL.md with a different frontmatter name.
export function skillInstallationName(
  skill: { name: string; location?: string },
  cloudNames: ReadonlySet<string>,
): string {
  if (!skill.location) return skill.name;
  const relative = path.relative(getZeroneSkillsDir(), skill.location);
  const [folder, file] = relative.split(path.sep);
  if (!file || folder === '..' || path.isAbsolute(relative)) return skill.name;
  return cloudNames.has(folder) ? folder : skill.name;
}

export async function resolveSkills(options: ResolveSkillsOptions = {}): Promise<ResolvedSkill[]> {
  const {
    agentId,
    enabledOnly = false,
    includeContent = false,
    extraUserSkillDirs = [getZeroneSkillsDir()],
  } = options;

  const registry = new SkillRegistry();
  await loadSkillsFromFilesystem(
    process.cwd(),
    ['user'],
    { extraUserSkillDirs },
    registry,
  );
  const cloudRecords = getAllCloudSkills();
  const cloudNames = new Set(cloudRecords.map(record => record.skillName));

  const dbSkillMap = agentId
    ? new Map(getAgentSkills(agentId).map((s) => [s.skillName, s.enabled]))
    : new Map<string, boolean>();

  const skillMap = new Map<string, { name: string; description: string; source: ResolvedSkill['source']; filePath?: string }>();
  const normalizedExtraDirs = extraUserSkillDirs.map((dir) => path.resolve(dir));

  for (const skill of registry.getAll()) {
    const filePath = skill.location;
    const resolvedFilePath = filePath ? path.resolve(filePath) : undefined;
    const isExtraUserSkill = resolvedFilePath
      ? normalizedExtraDirs.some((dir) => resolvedFilePath === dir || resolvedFilePath.startsWith(`${dir}${path.sep}`))
      : false;
    const name = skillInstallationName(skill, cloudNames);
    skillMap.set(name, {
      name,
      description: skill.description,
      source: isExtraUserSkill ? 'zerone' : 'global',
      filePath,
    });
  }

  for (const rec of cloudRecords) {
    if (!skillMap.has(rec.skillName)) {
      skillMap.set(rec.skillName, { name: rec.skillName, description: `云端技能: ${rec.skillName}`, source: 'cloud' });
    }
  }

  let results: ResolvedSkill[] = await Promise.all(Array.from(skillMap.values()).map(async (skill) => {
    const dbEnabled = dbSkillMap.get(skill.name);
    const enabled = dbEnabled ?? false;
    const hasDbRecord = dbEnabled !== undefined;
    const base: ResolvedSkill = { name: skill.name, description: skill.description, source: skill.source, enabled, hasDbRecord };
    if (includeContent && skill.filePath) {
      base.content = await readFile(skill.filePath, 'utf-8');
      base.filePath = skill.filePath;
    }
    return base;
  }));

  if (enabledOnly) {
    results = results.filter((s) => s.enabled);
  }

  results.sort((a, b) => a.name.localeCompare(b.name));

  return results;
}
