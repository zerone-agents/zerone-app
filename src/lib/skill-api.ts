'use client';

import { ipcFetch } from '@/lib/ipc-fetch';
import type { BackendSkillMeta } from '@/types';

// ── Module-level cache ──

let skillsCache: Map<string, { type: string; description: string }> | null = null;
let lastFetchAt = 0;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export interface CloudSkillsResult {
  skills: Map<string, { type: string; description: string }>;
  error: string | null;
}

// ── Public API ──

/**
 * Fetch skill metadata (type + description) from backend via Electron IPC.
 * Returns a map of skillName -> { type, description }.
 * Uses 5-minute cache. Returns empty map on failure.
 */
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
    // IPC not available (e.g. browser dev mode) — silent fallback
    return { skills: new Map(), error: null };
  }

  if (!json.success || !Array.isArray(json.data)) {
    const error = '无法获取云端技能信息';
    return { skills: new Map(), error };
  }

  skillsCache = new Map(
    json.data.map((skill) => [skill.name, { type: skill.type, description: skill.description }])
  );
  lastFetchAt = now;

  return { skills: skillsCache, error: null };
}

/** Clear the skills cache (e.g. after skill install/update). */
export function clearCloudSkillsCache(): void {
  skillsCache = null;
  lastFetchAt = 0;
}
