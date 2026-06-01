import fs from "fs";
import { addAgentSkill, getAllAgentConfigs } from "./db";
import { scanSkillsDir, getGlobalSkillsDir } from "./skill-scanner";
import type { SkillFile } from "./skill-scanner";

const GENERAL_AGENT_ID = "general";
const FALLBACK_INTERVAL_MS = 30_000;

function scanCustomSkills(): SkillFile[] {
  return scanSkillsDir(getGlobalSkillsDir(), "global");
}

function syncSkills(): void {
  const customSkills = scanCustomSkills();
  const allAgentConfigs = getAllAgentConfigs();

  // 给所有 cloud agent 添加自定义技能（enabled=1）
  for (const agentConfig of allAgentConfigs) {
    for (const skill of customSkills) {
      addAgentSkill(agentConfig.id, skill.name, true);
    }
  }

  // 给 general agent 添加自定义技能（enabled=1）
  for (const skill of customSkills) {
    addAgentSkill(GENERAL_AGENT_ID, skill.name, true);
  }

  // 不清理任何技能（云端技能由安装/激活流程管理）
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
  watchDir(getGlobalSkillsDir()); // 只 watch 自定义技能目录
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
