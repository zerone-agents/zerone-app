'use client';

import { ipcFetch } from '@/lib/ipc-fetch';
import type { BackendSkillMeta } from '@/types';

export type CloudSkillEntry = {
  type: string;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
};

let skillsCache: Map<string, CloudSkillEntry> | null = null;
let lastFetchAt = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

export interface CloudSkillsResult {
  skills: Map<string, CloudSkillEntry>;
  error: string | null;
}

export function resolveLocalizedField(zh: string, en: string, locale: string): string {
  if (locale === 'en' && en) return en;
  return zh || en || '';
}

export async function fetchCloudSkills(): Promise<CloudSkillsResult> {
  const now = Date.now();
  if (skillsCache && now - lastFetchAt < CACHE_TTL_MS) {
    return { skills: skillsCache, error: null };
  }

  const json = (await ipcFetch('/api/v1/skills')) as {
    success: boolean;
    data?: BackendSkillMeta[];
  } | null;

  if (!json) {
    console.warn('[skill-api] fetchCloudSkills: ipcFetch returned null for /api/v1/skills');
    return { skills: new Map(), error: null };
  }

  if (!json.success || !Array.isArray(json.data)) {
    console.warn('[skill-api] fetchCloudSkills: unexpected response', { success: json.success, isArray: Array.isArray(json.data) });
    const error = '无法获取云端技能信息';
    return { skills: new Map(), error };
  }

  skillsCache = new Map(
    json.data.map((skill) => [
      skill.name,
      {
        type: skill.type,
        title: skill.title,
        titleEn: skill.titleEn,
        description: skill.description,
        descriptionEn: skill.descriptionEn,
      },
    ])
  );
  lastFetchAt = now;

  const expertNames = json.data.filter(s => s.type === 'expert').map(s => s.name);
  const communityNames = json.data.filter(s => s.type === 'community').map(s => s.name);
  const otherCount = json.data.length - expertNames.length - communityNames.length;
  console.log('[skill-api] fetchCloudSkills: loaded', json.data.length, 'skills |', expertNames.length, 'expert:', expertNames, '|', communityNames.length, 'community:', communityNames, '|', otherCount, 'other');

  return { skills: skillsCache, error: null };
}

export function clearCloudSkillsCache(): void {
  skillsCache = null;
  lastFetchAt = 0;
}
