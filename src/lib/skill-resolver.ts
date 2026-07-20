import { getAgentSkills, getAllCloudSkills } from '@/lib/db';
import {
  getGlobalSkillsDir,
  getProjectSkillsDir,
  getZeroneSkillsDir,
  scanSkillsDir,
  type SkillFile,
} from '@/lib/skill-scanner';

export interface ResolvedSkill {
  name: string;
  description: string;
  source: 'cloud' | 'zerone' | 'global' | 'project';
  enabled: boolean;
  hasDbRecord: boolean;
  content?: string;
  filePath?: string;
}

export interface ResolveSkillsOptions {
  agentId?: string;
  cwd?: string;
  enabledOnly?: boolean;
  includeContent?: boolean;
}

export const DISABLED_SKILL_SENTINEL = '__zerone_no_enabled_skills__';

export function toAllowedSkills(enabledSkillNames: string[]): string[] {
  return enabledSkillNames.length > 0 ? enabledSkillNames : [DISABLED_SKILL_SENTINEL];
}

export function resolveSkills(options: ResolveSkillsOptions = {}): ResolvedSkill[] {
  const { agentId, cwd, enabledOnly = false, includeContent = false } = options;

  const zeroneDisk = scanSkillsDir(getZeroneSkillsDir(), 'zerone');
  const globalDisk = scanSkillsDir(getGlobalSkillsDir(), 'global');
  const cloudRecords = getAllCloudSkills();
  const cloudSkillNames = new Set(cloudRecords.map((r) => r.skillName));
  const cloudTypeMap = new Map(cloudRecords.map((r) => [r.skillName, r.type]));

  const dbSkillMap = agentId
    ? new Map(getAgentSkills(agentId).map((s) => [s.skillName, s.enabled]))
    : new Map<string, boolean>();

  const skillMap = new Map<string, { name: string; description: string; source: ResolvedSkill['source']; diskSkill?: SkillFile }>();

  for (const skill of zeroneDisk) {
    if (cloudSkillNames.has(skill.name)) {
      skillMap.set(skill.name, { name: skill.name, description: skill.description, source: 'zerone', diskSkill: skill });
    }
  }

  for (const skill of globalDisk) {
    if (!skillMap.has(skill.name)) {
      skillMap.set(skill.name, { name: skill.name, description: skill.description, source: 'global', diskSkill: skill });
    }
  }

  for (const rec of cloudRecords) {
    if (!skillMap.has(rec.skillName)) {
      skillMap.set(rec.skillName, { name: rec.skillName, description: `云端技能: ${rec.skillName}`, source: 'cloud' });
    }
  }

  if (cwd) {
    const projectDisk = scanSkillsDir(getProjectSkillsDir(cwd), 'project');
    for (const skill of projectDisk) {
      if (!skillMap.has(skill.name)) {
        skillMap.set(skill.name, { name: skill.name, description: skill.description, source: 'project', diskSkill: skill });
      }
    }
  }

  let results: ResolvedSkill[] = Array.from(skillMap.values()).map((skill) => {
    const dbEnabled = dbSkillMap.get(skill.name);
    const enabled = dbEnabled ?? false;
    const hasDbRecord = dbEnabled !== undefined;
    const base: ResolvedSkill = { name: skill.name, description: skill.description, source: skill.source, enabled, hasDbRecord };
    if (includeContent && skill.diskSkill) {
      base.content = skill.diskSkill.content;
      base.filePath = skill.diskSkill.filePath;
    }
    return base;
  });

  if (enabledOnly) {
    results = results.filter((s) => s.enabled);
  }

  results.sort((a, b) => a.name.localeCompare(b.name));

  return results;
}
