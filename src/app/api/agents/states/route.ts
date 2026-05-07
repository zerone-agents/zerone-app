import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import { AGENT_DEFAULT_SKILLS } from "@/lib/agent-default-skills";
import { getAgentSkills } from "@/lib/db";
import { parseSkillFrontMatter } from "@/lib/skill-parser";

function scanSkillNamesFromDir(dir: string): Set<string> {
  const names = new Set<string>();
  if (!fs.existsSync(dir)) return names;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      const isDir = entry.isDirectory() || (entry.isSymbolicLink() && fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory());
      if (!isDir) continue;
      const skillMdPath = path.join(fullPath, "SKILL.md");
      if (fs.existsSync(skillMdPath)) {
        const content = fs.readFileSync(skillMdPath, "utf-8");
        const meta = parseSkillFrontMatter(content);
        names.add(meta.name || entry.name);
      }
    }
  } catch {
    // ignore
  }
  return names;
}

function getInstalledYioneSkillNames(): Set<string> {
  const dir = path.join(os.homedir(), ".yione", "skills");
  if (!fs.existsSync(dir)) return new Set();
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const names = new Set<string>();
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      const isDir = entry.isDirectory() || (entry.isSymbolicLink() && fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory());
      if (isDir && fs.existsSync(path.join(fullPath, "SKILL.md"))) {
        names.add(entry.name);
      }
    }
    return names;
  } catch {
    return new Set();
  }
}

export async function GET() {
  try {
    const installedSkills = getInstalledYioneSkillNames();
    const yioneSkillNames = scanSkillNamesFromDir(path.join(os.homedir(), ".yione", "skills"));
    const openagentSkillNames = scanSkillNamesFromDir(path.join(os.homedir(), ".openagent", "skills"));
    const allDiskSkills = new Set([...yioneSkillNames, ...openagentSkillNames]);

    const states: Record<string, boolean> = {};
    const skillCounts: Record<string, number> = {};

    for (const [agentId, defaultSkills] of Object.entries(AGENT_DEFAULT_SKILLS)) {
      const dbSkills = getAgentSkills(agentId);
      const dbSkillMap = new Map(dbSkills.map(s => [s.skillName, s.enabled]));
      const enabledDbSkills = dbSkills.filter(s => s.enabled).map(s => s.skillName);

      const enabledCount = allDiskSkills.size > 0
        ? [...allDiskSkills].filter(skillName => {
            if (dbSkillMap.has(skillName)) return dbSkillMap.get(skillName);
            return defaultSkills.includes(skillName);
          }).length
        : defaultSkills.length;

      skillCounts[agentId] = enabledCount;

      if (defaultSkills.length > 0) {
        states[agentId] = defaultSkills.every(s => installedSkills.has(s));
      } else {
        states[agentId] = true;
      }
    }

    return NextResponse.json({ states, skillCounts });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to get agent states" },
      { status: 500 }
    );
  }
}
