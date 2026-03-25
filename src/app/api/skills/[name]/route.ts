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

// --- Skill file finder ---

function isDirOrSymlinkToDir(p: string, entry: fs.Dirent): boolean {
  return entry.isDirectory() || (entry.isSymbolicLink() && fs.existsSync(p) && fs.statSync(p).isDirectory());
}

function findSkillFile(
  name: string,
  scope: "global" | "all",
  cwd?: string
): SkillFile | null {
  // Helper: try to read a SKILL.md and create a SkillFile
  function readSkillFile(filePath: string, fallbackName: string, source: "global" | "project", kind: "agent_skill" | "slash_command"): SkillFile | null {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, "utf-8");
    if (kind === "agent_skill") {
      const meta = parseSkillFrontMatter(content);
      const skillName = meta.name || fallbackName;
      const description = meta.description || `Skill: /${skillName}`;
      return { name: skillName, description, content, source, kind, filePath };
    } else {
      const firstLine = content.split("\n")[0]?.trim() || "";
      const description = firstLine.startsWith("#")
        ? firstLine.replace(/^#+\s*/, "")
        : firstLine || `Skill: /${fallbackName}`;
      return { name: fallbackName, description, content, source, kind, filePath };
    }
  }

  if (scope === "all" && cwd) {
    // Search project first
    // 1. {cwd}/.claude/skills/{name}/SKILL.md (level 1)
    const projectSkillL1 = path.join(getProjectSkillsDir(cwd), name, "SKILL.md");
    const found = readSkillFile(projectSkillL1, name, "project", "agent_skill");
    if (found) return found;

    // 2. For each dir in {cwd}/.claude/skills/*/, check {dir}/skills/{name}/SKILL.md (level 2)
    const projectSkillsDir = getProjectSkillsDir(cwd);
    if (fs.existsSync(projectSkillsDir)) {
      try {
        const entries = fs.readdirSync(projectSkillsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name.startsWith(".")) continue;
          const entryPath = path.join(projectSkillsDir, entry.name);
          if (!isDirOrSymlinkToDir(entryPath, entry)) continue;
          const level2Path = path.join(entryPath, "skills", name, "SKILL.md");
          const found = readSkillFile(level2Path, name, "project", "agent_skill");
          if (found) return found;
        }
      } catch {
        // ignore
      }
    }

    // 3. {cwd}/.claude/commands/{name}.md
    const projectCmd = path.join(getProjectCommandsDir(cwd), `${name}.md`);
    const foundCmd = readSkillFile(projectCmd, name, "project", "slash_command");
    if (foundCmd) return foundCmd;

    // 4. Search by front-matter name for project skills
    if (fs.existsSync(projectSkillsDir)) {
      try {
        const entries = fs.readdirSync(projectSkillsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name.startsWith(".")) continue;
          const entryPath = path.join(projectSkillsDir, entry.name);
          if (!isDirOrSymlinkToDir(entryPath, entry)) continue;
          const level1Path = path.join(entryPath, "SKILL.md");
          const found = readSkillFile(level1Path, entry.name, "project", "agent_skill");
          if (found && found.name === name) return found;

          // Also check level 2
          const subSkillsDir = path.join(entryPath, "skills");
          if (fs.existsSync(subSkillsDir)) {
            try {
              const subEntries = fs.readdirSync(subSkillsDir, { withFileTypes: true });
              for (const subEntry of subEntries) {
                if (subEntry.name.startsWith(".")) continue;
                const subEntryPath = path.join(subSkillsDir, subEntry.name);
                if (!isDirOrSymlinkToDir(subEntryPath, subEntry)) continue;
                const level2Path = path.join(subSkillsDir, subEntry.name, "SKILL.md");
                const found2 = readSkillFile(level2Path, subEntry.name, "project", "agent_skill");
                if (found2 && found2.name === name) return found2;
              }
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
    }

    // 5. Fall back to global search
    return findSkillFile(name, "global");
  }

  // scope=global
  // 1. ~/.claude/skills/{name}/SKILL.md (level 1)
  const globalSkillL1 = path.join(getGlobalSkillsDir(), name, "SKILL.md");
  const foundL1 = readSkillFile(globalSkillL1, name, "global", "agent_skill");
  if (foundL1) return foundL1;

  // 2. For each dir in ~/.claude/skills/*/, check {dir}/skills/{name}/SKILL.md (level 2)
  const globalSkillsDir = getGlobalSkillsDir();
  if (fs.existsSync(globalSkillsDir)) {
    try {
      const entries = fs.readdirSync(globalSkillsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const entryPath = path.join(globalSkillsDir, entry.name);
        if (!isDirOrSymlinkToDir(entryPath, entry)) continue;
        const level2Path = path.join(entryPath, "skills", name, "SKILL.md");
        const found = readSkillFile(level2Path, name, "global", "agent_skill");
        if (found) return found;
      }
    } catch {
      // ignore
    }
  }

  // 3. ~/.claude/commands/{name}.md
  const globalCmd = path.join(getGlobalCommandsDir(), `${name}.md`);
  const foundCmd = readSkillFile(globalCmd, name, "global", "slash_command");
  if (foundCmd) return foundCmd;

  // 4. Search by front-matter name for global skills
  if (fs.existsSync(globalSkillsDir)) {
    try {
      const entries = fs.readdirSync(globalSkillsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const entryPath = path.join(globalSkillsDir, entry.name);
        if (!isDirOrSymlinkToDir(entryPath, entry)) continue;
        const level1Path = path.join(entryPath, "SKILL.md");
        const found = readSkillFile(level1Path, entry.name, "global", "agent_skill");
        if (found && found.name === name) return found;

        // Also check level 2
        const subSkillsDir = path.join(entryPath, "skills");
        if (fs.existsSync(subSkillsDir)) {
          try {
            const subEntries = fs.readdirSync(subSkillsDir, { withFileTypes: true });
            for (const subEntry of subEntries) {
              if (subEntry.name.startsWith(".")) continue;
              const subEntryPath = path.join(subSkillsDir, subEntry.name);
              if (!isDirOrSymlinkToDir(subEntryPath, subEntry)) continue;
              const level2Path = path.join(subSkillsDir, subEntry.name, "SKILL.md");
              const found2 = readSkillFile(level2Path, subEntry.name, "global", "agent_skill");
              if (found2 && found2.name === name) return found2;
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return null;
}

// --- GET handler ---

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
