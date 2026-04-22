import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";

interface SkillFile {
  name: string;
  description: string;
  content: string;
  source: "global" | "project";
  agent_id?: string;
  filePath: string;
}

function getOpenagentBaseDir(): string {
  return path.join(os.homedir(), ".openagent");
}

function getAgentSkillsDir(agentId: string): string {
  return path.join(getOpenagentBaseDir(), agentId, "skills");
}

function getProjectSkillsDir(cwd?: string): string {
  return path.join(cwd || process.cwd(), ".openagent", "skills");
}

function parseSkillFrontMatter(content: string): { name?: string; description?: string } {
  const fmMatch = content.match(/^---\r?\n([\s\S]+?)\r?\n---/);
  if (!fmMatch) return {};

  const frontMatter = fmMatch[1];
  const lines = frontMatter.split(/\r?\n/);
  const result: { name?: string; description?: string } = {};

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const nameMatch = line.match(/^name:\s*(.+)/);
    if (nameMatch) {
      result.name = nameMatch[1].trim();
      continue;
    }

    if (/^description:\s*\|/.test(line)) {
      const descLines: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\s+/.test(lines[j])) {
          descLines.push(lines[j].trim());
        } else {
          break;
        }
      }
      if (descLines.length > 0) {
        result.description = descLines.filter(Boolean).join(" ");
      }
      continue;
    }

    const descMatch = line.match(/^description:\s+(.+)/);
    if (descMatch) {
      result.description = descMatch[1].trim();
    }
  }
  return result;
}

function scanSkillsDir(
  dir: string,
  source: "global" | "project",
  agentId?: string,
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
        skills.push({ name, description, content, source, agent_id: agentId, filePath: level1Path });
      }
    }
  } catch {
    // ignore read errors
  }
  return skills;
}

function discoverAgentSkillDirs(): Array<{ agentId: string; skillsDir: string }> {
  const baseDir = getOpenagentBaseDir();
  const results: Array<{ agentId: string; skillsDir: string }> = [];
  if (!fs.existsSync(baseDir)) return results;

  try {
    const entries = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".")) continue;
      const skillsDir = path.join(baseDir, entry.name, "skills");
      if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
        results.push({ agentId: entry.name, skillsDir });
      }
    }
  } catch {
    // ignore
  }
  return results;
}

export async function GET(request: NextRequest) {
  try {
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

    let all: SkillFile[] = [];

    if (agentId) {
      all = scanSkillsDir(getAgentSkillsDir(agentId), "global", agentId);
    } else {
      const agentDirs = discoverAgentSkillDirs();
      for (const { agentId: aid, skillsDir } of agentDirs) {
        all.push(...scanSkillsDir(skillsDir, "global", aid));
      }
    }

    if (scope === "all" && cwd) {
      const projectSkills = scanSkillsDir(getProjectSkillsDir(cwd), "project");
      const projectNames = new Set(projectSkills.map((s) => s.name));
      const dedupedGlobal = all.filter((s) => !projectNames.has(s.name));
      all = [...projectSkills, ...dedupedGlobal];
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
