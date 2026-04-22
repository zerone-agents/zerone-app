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

function isDirOrSymlinkToDir(p: string, entry: fs.Dirent): boolean {
  return entry.isDirectory() || (entry.isSymbolicLink() && fs.existsSync(p) && fs.statSync(p).isDirectory());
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

function findSkillFile(
  name: string,
  scope: "global" | "all",
  cwd?: string,
  agentId?: string,
): SkillFile | null {
  function readSkillFile(
    filePath: string,
    fallbackName: string,
    source: "global" | "project",
    aid?: string,
  ): SkillFile | null {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, "utf-8");
    const meta = parseSkillFrontMatter(content);
    const skillName = meta.name || fallbackName;
    const description = meta.description || `Skill: /${skillName}`;
    return { name: skillName, description, content, source, agent_id: aid, filePath };
  }

  if (scope === "all" && cwd) {
    const projectSkillL1 = path.join(getProjectSkillsDir(cwd), name, "SKILL.md");
    const found = readSkillFile(projectSkillL1, name, "project");
    if (found) return found;

    const projectSkillsDir = getProjectSkillsDir(cwd);
    if (fs.existsSync(projectSkillsDir)) {
      try {
        const entries = fs.readdirSync(projectSkillsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name.startsWith(".")) continue;
          const entryPath = path.join(projectSkillsDir, entry.name);
          if (!isDirOrSymlinkToDir(entryPath, entry)) continue;
          const level1Path = path.join(entryPath, "SKILL.md");
          const found = readSkillFile(level1Path, entry.name, "project");
          if (found && found.name === name) return found;
        }
      } catch {
        // ignore
      }
    }

    return findSkillFile(name, "global", undefined, agentId);
  }

  if (agentId) {
    const agentSkillL1 = path.join(getAgentSkillsDir(agentId), name, "SKILL.md");
    const foundL1 = readSkillFile(agentSkillL1, name, "global", agentId);
    if (foundL1) return foundL1;

    const agentSkillsDir = getAgentSkillsDir(agentId);
    if (fs.existsSync(agentSkillsDir)) {
      try {
        const entries = fs.readdirSync(agentSkillsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name.startsWith(".")) continue;
          const entryPath = path.join(agentSkillsDir, entry.name);
          if (!isDirOrSymlinkToDir(entryPath, entry)) continue;
          const level1Path = path.join(entryPath, "SKILL.md");
          const found = readSkillFile(level1Path, entry.name, "global", agentId);
          if (found && found.name === name) return found;
        }
      } catch {
        // ignore
      }
    }

    return null;
  }

  const agentDirs = discoverAgentSkillDirs();
  for (const { agentId: aid, skillsDir } of agentDirs) {
    const level1Path = path.join(skillsDir, name, "SKILL.md");
    const found = readSkillFile(level1Path, name, "global", aid);
    if (found) return found;

    if (fs.existsSync(skillsDir)) {
      try {
        const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name.startsWith(".")) continue;
          const entryPath = path.join(skillsDir, entry.name);
          if (!isDirOrSymlinkToDir(entryPath, entry)) continue;
          const skPath = path.join(entryPath, "SKILL.md");
          const found = readSkillFile(skPath, entry.name, "global", aid);
          if (found && found.name === name) return found;
        }
      } catch {
        // ignore
      }
    }
  }

  return null;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const { name } = await params;
    const url = request.nextUrl;
    const scope = (url.searchParams.get("scope") as "global" | "all") || "global";
    const cwd = url.searchParams.get("cwd") || undefined;
    const agentId = url.searchParams.get("agent_id") || undefined;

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

    const skill = findSkillFile(name, scope, cwd, agentId);
    if (!skill) {
      return NextResponse.json({ error: "Skill not found" }, { status: 404 });
    }

    return NextResponse.json({ skill });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to read skill" },
      { status: 500 }
    );
  }
}
