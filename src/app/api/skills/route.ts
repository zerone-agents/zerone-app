import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import { getAgentSkills } from "@/lib/db";
import { parseSkillFrontMatter } from "@/lib/skill-parser";
import { startSkillAutoAdder } from "@/lib/skill-auto-add";

interface SkillFile {
  name: string;
  description: string;
  content: string;
  source: "global" | "yione" | "project";
  filePath: string;
}

function getGlobalSkillsDir(): string {
  return path.join(os.homedir(), ".openagent", "skills");
}

function getYioneSkillsDir(): string {
  return path.join(os.homedir(), ".yione", "skills");
}

function getProjectSkillsDir(cwd?: string): string {
  return path.join(cwd || process.cwd(), ".openagent", "skills");
}

function scanSkillsDir(
  dir: string,
  source: "global" | "yione" | "project",
): SkillFile[] {
  const skills: SkillFile[] = [];
  if (!fs.existsSync(dir)) return skills;

  function isDirOrSymlinkToDir(p: string, entry: fs.Dirent): boolean {
    return entry.isDirectory() || (entry.isSymbolicLink() && fs.existsSync(p) && fs.statSync(p).isDirectory());
  }

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      if (!isDirOrSymlinkToDir(fullPath, entry)) continue;

      const level1Path = path.join(fullPath, "SKILL.md");
      if (fs.existsSync(level1Path)) {
        const content = fs.readFileSync(level1Path, "utf-8");
        const meta = parseSkillFrontMatter(content);
        const name = meta.name || entry.name;
        const description = meta.description || `Skill: /${name}`;
        skills.push({ name, description, content, source, filePath: level1Path });
      }
    }
  } catch {
    // ignore read errors
  }
  return skills;
}

export async function GET(request: NextRequest) {
  try {
    startSkillAutoAdder();
    const scope = request.nextUrl.searchParams.get("scope") || "global";
    const cwd = request.nextUrl.searchParams.get("cwd") || undefined;
    const agentId = request.nextUrl.searchParams.get("agent_id") || undefined;

    if (scope !== "global" && scope !== "all") {
      return NextResponse.json(
        { error: "Invalid scope; expected 'global' or 'all'" },
        { status: 400 }
      );
    }

    if (scope === "all" && !cwd) {
      return NextResponse.json(
        { error: "cwd is required when scope=all" },
        { status: 400 }
      );
    }

    // 1. Scan global skills
    let globalSkills = scanSkillsDir(getGlobalSkillsDir(), "global");

    // 2. Scan YiOne app-level skills (~/.yione/skills/)
    let yioneSkills = scanSkillsDir(getYioneSkillsDir(), "yione");

    // 3. Filter global + yione skills by agent DB config if agent_id is specified
    if (agentId) {
      const agentSkills = getAgentSkills(agentId);
      const enabledSkillNames = new Set(agentSkills.filter(s => s.enabled).map(s => s.skillName));
      globalSkills = globalSkills.filter(skill => enabledSkillNames.has(skill.name));
      yioneSkills = yioneSkills.filter(skill => enabledSkillNames.has(skill.name));
    }

    let all: SkillFile[] = [];

    // 4. Scan project skills (not restricted by allowlist)
    if (scope === "all" && cwd) {
      const projectSkills = scanSkillsDir(getProjectSkillsDir(cwd), "project");
      const projectNames = new Set(projectSkills.map((s) => s.name));
      const dedupedYione = yioneSkills.filter((s) => !projectNames.has(s.name));
      const yioneNames = new Set(yioneSkills.map((s) => s.name));
      const dedupedGlobal = globalSkills.filter((s) => !projectNames.has(s.name) && !yioneNames.has(s.name));
      all = [...projectSkills, ...dedupedYione, ...dedupedGlobal];
    } else {
      const yioneNames = new Set(yioneSkills.map((s) => s.name));
      const dedupedGlobal = globalSkills.filter((s) => !yioneNames.has(s.name));
      all = [...yioneSkills, ...dedupedGlobal];
    }

    all.sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({ skills: all });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skills" },
      { status: 500 }
    );
  }
}
