import fs from "fs";
import { getAgentSkills, addAgentSkill, pruneStaleSkillsFromAllAgents } from "./db";
import { scanSkillsDir, getGlobalSkillsDir, getYioneSkillsDir } from "./skill-scanner";

const GENERAL_AGENT_ID = "general";
const FALLBACK_INTERVAL_MS = 30_000;

function scanAllInstalledSkillNames(): string[] {
  const names = new Set<string>();
  for (const s of scanSkillsDir(getGlobalSkillsDir(), "global")) names.add(s.name);
  for (const s of scanSkillsDir(getYioneSkillsDir(), "yione")) names.add(s.name);
  return [...names];
}

function syncSkills(): void {
  const allInstalled = scanAllInstalledSkillNames();
  const installedSet = new Set(allInstalled);

  const dbSkills = getAgentSkills(GENERAL_AGENT_ID);
  const dbSkillNames = new Set(dbSkills.map(s => s.skillName));

  for (const skillName of allInstalled) {
    if (!dbSkillNames.has(skillName)) {
      addAgentSkill(GENERAL_AGENT_ID, skillName);
      console.log(`[skill-auto-add] Added new skill "${skillName}" to general agent`);
    }
  }

  for (const dbSkill of dbSkills) {
    if (!installedSet.has(dbSkill.skillName)) {
      console.log(`[skill-auto-add] Removed stale skill "${dbSkill.skillName}" from general agent`);
    }
  }

  pruneStaleSkillsFromAllAgents(allInstalled);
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
