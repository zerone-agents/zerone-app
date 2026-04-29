import fs from "fs";
import path from "path";
import os from "os";
import { getAgentSkills, addAgentSkill } from "./db";
import { parseSkillFrontMatter } from "./skill-parser";

const GENERAL_AGENT_ID = "general";

function getOpenagentSkillsDir(): string {
  return path.join(os.homedir(), ".openagent", "skills");
}

function scanOpenagentSkills(): string[] {
  const dir = getOpenagentSkillsDir();
  const skills: string[] = [];
  if (!fs.existsSync(dir)) return skills;

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      if (!entry.isDirectory() && !(entry.isSymbolicLink() && fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory())) continue;

      const skillMdPath = path.join(fullPath, "SKILL.md");
      if (fs.existsSync(skillMdPath)) {
        const content = fs.readFileSync(skillMdPath, "utf-8");
        const meta = parseSkillFrontMatter(content);
        skills.push(meta.name || entry.name);
      }
    }
  } catch {
    // ignore scan errors
  }
  return skills;
}

function syncNewSkillsToGeneral(): void {
  const installedSkills = scanOpenagentSkills();
  const dbSkills = getAgentSkills(GENERAL_AGENT_ID);
  const dbSkillNames = new Set(dbSkills.map(s => s.skillName));

  for (const skillName of installedSkills) {
    if (!dbSkillNames.has(skillName)) {
      addAgentSkill(GENERAL_AGENT_ID, skillName);
      console.log(`[skill-auto-add] Added new skill "${skillName}" to general agent`);
    }
  }
}

let intervalId: NodeJS.Timeout | null = null;

export function startSkillAutoAdder(intervalMs = 1000): void {
  if (intervalId) return;
  syncNewSkillsToGeneral();
  intervalId = setInterval(syncNewSkillsToGeneral, intervalMs);
  console.log(`[skill-auto-add] Started with ${intervalMs}ms interval`);
}

export function stopSkillAutoAdder(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    console.log("[skill-auto-add] Stopped");
  }
}