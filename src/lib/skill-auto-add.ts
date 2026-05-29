import fs from "fs";
import {
  getAgentSkills,
  addAgentSkill,
  pruneStaleSkillsFromAllAgents,
  clearOldSkillCache,
  getAllAgentConfigs,
} from "./db";
import { scanSkillsDir, getGlobalSkillsDir, getYioneSkillsDir } from "./skill-scanner";
import type { SkillFile } from "./skill-scanner";

const GENERAL_AGENT_ID = "general";
const FALLBACK_INTERVAL_MS = 30_000;

function scanAllInstalledSkills(): SkillFile[] {
  const skills: SkillFile[] = [];
  for (const s of scanSkillsDir(getGlobalSkillsDir(), "global")) skills.push(s);
  for (const s of scanSkillsDir(getYioneSkillsDir(), "yione")) skills.push(s);
  return skills;
}

function syncSkills(): void {
  const allInstalled = scanAllInstalledSkills();
  const allAgentConfigs = getAllAgentConfigs();

  // 处理所有云端 agent
  for (const agentConfig of allAgentConfigs) {
    const defaultSkills = (agentConfig.config as Record<string, unknown> | undefined)?.defaultSkills as string[] | undefined;
    const agentId = agentConfig.id;

    for (const skill of allInstalled) {
      const isExpert = skill.type === 'expert';
      const isBound = defaultSkills?.includes(skill.name) ?? false;

      // 默认值：社区/自定义 → enable，专家 → 绑定的 enable，未绑定的 disable
      const defaultEnabled = isExpert ? isBound : true;

      addAgentSkill(agentId, skill.name, defaultEnabled);
    }
  }

  // 处理 general agent（没有 defaultSkills）
  for (const skill of allInstalled) {
    const isExpert = skill.type === 'expert';
    addAgentSkill(GENERAL_AGENT_ID, skill.name, !isExpert);
  }

  // 清理 stale 技能
  const allSkillNames = allInstalled.map(s => s.name);
  pruneStaleSkillsFromAllAgents(allSkillNames);

  // 清理旧缓存（保留 30 分钟）
  clearOldSkillCache(30 * 60 * 1000);
}

const watchers: fs.FSWatcher[] = [];
let debounceTimer: NodeJS.Timeout | null = null;
let fallbackIntervalId: NodeJS.Timeout | null = null;

function onDirChange(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    syncSkills();
    debounceTimer = null;
  }, 300);
}

function watchDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  watchers.push(
    fs.watch(dir, { recursive: true }, (_event, filename) => {
      if (filename && !filename.startsWith(".")) {
        onDirChange();
      }
    })
  );
}

export function startSkillAutoAdder(): void {
  if (watchers.length > 0) return;
  syncSkills();
  watchDir(getGlobalSkillsDir());
  watchDir(getYioneSkillsDir());
  fallbackIntervalId = setInterval(syncSkills, FALLBACK_INTERVAL_MS);
  console.log("[skill-auto-add] Started (fs.watch + 30s fallback)");
}

export function stopSkillAutoAdder(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (fallbackIntervalId) {
    clearInterval(fallbackIntervalId);
    fallbackIntervalId = null;
  }
  for (const w of watchers) w.close();
  watchers.length = 0;
  console.log("[skill-auto-add] Stopped");
}
