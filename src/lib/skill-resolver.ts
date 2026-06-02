import { getAgentSkills, getAllCloudSkills } from '@/lib/db';
import {
  getGlobalSkillsDir,
  getProjectSkillsDir,
  getYioneSkillsDir,
  scanSkillsDir,
} from '@/lib/skill-scanner';

export interface ResolvedSkill {
  name: string;
  description: string;
  source: 'cloud' | 'yione' | 'global' | 'project';
  enabled: boolean;
  hasDbRecord: boolean;
}

export interface ResolveSkillsOptions {
  agentId?: string;
  cwd?: string;
  enabledOnly?: boolean;
}

export function resolveSkills(options: ResolveSkillsOptions = {}): ResolvedSkill[] {
  const { agentId, cwd, enabledOnly = false } = options;

  const yioneDisk = scanSkillsDir(getYioneSkillsDir(), 'yione');
  const globalDisk = scanSkillsDir(getGlobalSkillsDir(), 'global');
  const cloudRecords = getAllCloudSkills();
  const cloudSkillNames = new Set(cloudRecords.map((r) => r.skillName));
  const cloudTypeMap = new Map(cloudRecords.map((r) => [r.skillName, r.type]));

  const dbSkillMap = agentId
    ? new Map(getAgentSkills(agentId).map((s) => [s.skillName, s.enabled]))
    : new Map<string, boolean>();

  const skillMap = new Map<string, { name: string; description: string; source: ResolvedSkill['source'] }>();

  for (const skill of yioneDisk) {
    if (cloudSkillNames.has(skill.name)) {
      skillMap.set(skill.name, { name: skill.name, description: skill.description, source: 'yione' });
    }
  }

  for (const skill of globalDisk) {
    if (!skillMap.has(skill.name)) {
      skillMap.set(skill.name, { name: skill.name, description: skill.description, source: 'global' });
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
        skillMap.set(skill.name, { name: skill.name, description: skill.description, source: 'project' });
      }
    }
  }

  let results: ResolvedSkill[] = Array.from(skillMap.values()).map((skill) => {
    const dbEnabled = dbSkillMap.get(skill.name);
    if (dbEnabled !== undefined) {
      return { ...skill, enabled: dbEnabled, hasDbRecord: true };
    }
    const cloudType = cloudTypeMap.get(skill.name);
    const enabled = cloudType === 'expert' ? false : true;
    return { ...skill, enabled, hasDbRecord: false };
  });

  if (enabledOnly) {
    results = results.filter((s) => s.enabled);
  }

  results.sort((a, b) => a.name.localeCompare(b.name));

  return results;
}
