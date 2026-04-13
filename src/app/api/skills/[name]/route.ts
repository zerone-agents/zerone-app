import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";

interface SkillFile {
  name: string;
  description: string;
  content: string;
  source: "global" | "project";
  filePath: string;
}

function getGlobalSkillsDir(): string {
  return path.join(os.homedir(), ".openagent", "skills");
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

function findSkillFile(
  name: string,
  scope: "global" | "all",
  cwd?: string
): SkillFile | null {
  function readSkillFile(filePath: string, fallbackName: string, source: "global" | "project"): SkillFile | null {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, "utf-8");
    const meta = parseSkillFrontMatter(content);
    const skillName = meta.name || fallbackName;
    const description = meta.description || `Skill: /${skillName}`;
    return { name: skillName, description, content, source, filePath };
  }

  if (scope === "all" && cwd) {
    // 1. {cwd}/.openagent/skills/{name}/SKILL.md
    const projectSkillL1 = path.join(getProjectSkillsDir(cwd), name, "SKILL.md");
    const found = readSkillFile(projectSkillL1, name, "project");
    if (found) return found;

    // 2. Search by front-matter name for project skills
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

    // 3. Fall back to global search
    return findSkillFile(name, "global");
  }

  // scope=global
  // 1. ~/.openagent/skills/{name}/SKILL.md
  const globalSkillL1 = path.join(getGlobalSkillsDir(), name, "SKILL.md");
  const foundL1 = readSkillFile(globalSkillL1, name, "global");
  if (foundL1) return foundL1;

  // 2. Search by front-matter name for global skills
  const globalSkillsDir = getGlobalSkillsDir();
  if (fs.existsSync(globalSkillsDir)) {
    try {
      const entries = fs.readdirSync(globalSkillsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const entryPath = path.join(globalSkillsDir, entry.name);
        if (!isDirOrSymlinkToDir(entryPath, entry)) continue;
        const level1Path = path.join(entryPath, "SKILL.md");
        const found = readSkillFile(level1Path, entry.name, "global");
        if (found && found.name === name) return found;
      }
    } catch {
      // ignore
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

    const skill = findSkillFile(name, scope, cwd);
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