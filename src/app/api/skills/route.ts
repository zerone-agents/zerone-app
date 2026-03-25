import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";

interface SkillFile {
  name: string;
  description: string;
  content: string;
  source: "global" | "project";
  kind: "agent_skill" | "slash_command";
  filePath: string;
}

// --- Path helpers ---

function getGlobalSkillsDir(): string {
  return path.join(os.homedir(), ".claude", "skills");
}

function getGlobalCommandsDir(): string {
  return path.join(os.homedir(), ".claude", "commands");
}

function getProjectSkillsDir(cwd?: string): string {
  return path.join(cwd || process.cwd(), ".claude", "skills");
}

function getProjectCommandsDir(cwd?: string): string {
  return path.join(cwd || process.cwd(), ".claude", "commands");
}

// --- Front matter parser ---

/**
 * Parse YAML front matter from SKILL.md content.
 * Extracts `name` and `description` fields from the --- delimited block.
 */
function parseSkillFrontMatter(content: string): { name?: string; description?: string } {
  // Extract front matter between --- delimiters
  const fmMatch = content.match(/^---\r?\n([\s\S]+?)\r?\n---/);
  if (!fmMatch) return {};

  const frontMatter = fmMatch[1];
  const lines = frontMatter.split(/\r?\n/);
  const result: { name?: string; description?: string } = {};

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Match name: value
    const nameMatch = line.match(/^name:\s*(.+)/);
    if (nameMatch) {
      result.name = nameMatch[1].trim();
      continue;
    }

    // Match description: | (multi-line YAML block scalar) — check FIRST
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

    // Match description: value (single-line)
    const descMatch = line.match(/^description:\s+(.+)/);
    if (descMatch) {
      result.description = descMatch[1].trim();
    }
  }
  return result;
}

// --- Scanners ---

/**
 * Scan a skills directory for SKILL.md files at two levels:
 *   Level 1: {dir}/{name}/SKILL.md
 *   Level 2: {dir}/{name}/skills/{sub}/SKILL.md  (nested sub-skills)
 */
function scanSkillsDir(
  dir: string,
  depth: 1 | 2 = 2,
  source: "global" | "project"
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

      // Level 1: {dir}/{entry.name}/SKILL.md
      const level1Path = path.join(fullPath, "SKILL.md");
      if (fs.existsSync(level1Path)) {
        const content = fs.readFileSync(level1Path, "utf-8");
        const meta = parseSkillFrontMatter(content);
        const name = meta.name || entry.name;
        const description = meta.description || `Skill: /${name}`;
        skills.push({ name, description, content, source, kind: "agent_skill", filePath: level1Path });
      }

      // Level 2 (if depth=2): {dir}/{entry.name}/skills/*/SKILL.md
      if (depth === 2) {
        const subSkillsDir = path.join(fullPath, "skills");
        if (fs.existsSync(subSkillsDir)) {
          try {
            const subEntries = fs.readdirSync(subSkillsDir, { withFileTypes: true });
            for (const subEntry of subEntries) {
              if (subEntry.name.startsWith(".")) continue;
              const subFullPath = path.join(subSkillsDir, subEntry.name);
              if (!isDirOrSymlinkToDir(subFullPath, subEntry)) continue;
              const level2Path = path.join(subFullPath, "SKILL.md");
              if (fs.existsSync(level2Path)) {
                const content = fs.readFileSync(level2Path, "utf-8");
                const meta = parseSkillFrontMatter(content);
                const name = meta.name || subEntry.name;
                const description = meta.description || `Skill: /${name}`;
                skills.push({ name, description, content, source, kind: "agent_skill", filePath: level2Path });
              }
            }
          } catch {
            // ignore read errors
          }
        }
      }
    }
  } catch {
    // ignore read errors
  }
  return skills;
}

/**
 * Flat scan of *.md files in a commands directory (NO recursion into subdirectories).
 * Extracts name from filename (strip .md), description from first line.
 */
function scanCommandsDir(dir: string, source: "global" | "project"): SkillFile[] {
  const skills: SkillFile[] = [];
  if (!fs.existsSync(dir)) return skills;

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      if (!entry.name.endsWith(".md")) continue;

      const baseName = entry.name.replace(/\.md$/, "");
      const filePath = path.join(dir, entry.name);
      const content = fs.readFileSync(filePath, "utf-8");
      const firstLine = content.split("\n")[0]?.trim() || "";
      const description = firstLine.startsWith("#")
        ? firstLine.replace(/^#+\s*/, "")
        : firstLine || `Skill: /${baseName}`;

      skills.push({ name: baseName, description, content, source, kind: "slash_command", filePath });
    }
  } catch {
    // ignore read errors
  }
  return skills;
}

// --- GET handler ---

export async function GET(request: NextRequest) {
  try {
    const scope = request.nextUrl.searchParams.get("scope") || "global";
    const cwd = request.nextUrl.searchParams.get("cwd") || undefined;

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

    // Always scan global
    const globalSkills = scanSkillsDir(getGlobalSkillsDir(), 2, "global");
    const globalCommands = scanCommandsDir(getGlobalCommandsDir(), "global");

    // Dedup global: skills take priority over commands with same name
    const globalCommandNames = new Set(globalCommands.map((s) => s.name));
    const dedupedGlobalSkills = globalSkills.filter(
      (s) => !globalCommandNames.has(s.name)
    );
    // Remove command entries that already exist as skills
    const globalSkillNames = new Set(globalSkills.map((s) => s.name));
    const dedupedGlobalCommands = globalCommands.filter(
      (s) => !globalSkillNames.has(s.name)
    );
    let all: SkillFile[] = [...dedupedGlobalSkills, ...dedupedGlobalCommands];

    if (scope === "all" && cwd) {
      const projectSkills = scanSkillsDir(getProjectSkillsDir(cwd), 2, "project");
      const projectCommands = scanCommandsDir(getProjectCommandsDir(cwd), "project");

      // Dedup project: skills take priority over commands with same name
      const projectSkillNames = new Set(projectSkills.map((s) => s.name));
      const dedupedProjectCommands = projectCommands.filter(
        (s) => !projectSkillNames.has(s.name)
      );

      const projectItems = [...projectSkills, ...dedupedProjectCommands];

      // Dedup: project items take priority on name collision with global
      const projectNames = new Set(projectItems.map((s) => s.name));
      const dedupedGlobal = all.filter((s) => !projectNames.has(s.name));

      all = [...projectItems, ...dedupedGlobal];
    }

    // Sort by name
    all.sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({ skills: all });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skills" },
      { status: 500 }
    );
  }
}
