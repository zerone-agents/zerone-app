import fs from "fs";
import path from "path";
import os from "os";
import { parseSkillFrontMatter } from "./skill-parser";

export interface SkillFile {
  name: string;
  description: string;
  content: string;
  source: "global" | "zerone" | "project";
  filePath: string;
  type?: string;
}

export function getGlobalSkillsDir(): string {
  return path.join(os.homedir(), ".openagent", "skills");
}

export function getZeroneSkillsDir(): string {
  return path.join(os.homedir(), ".zerone", "skills");
}

export function getProjectSkillsDir(cwd?: string): string {
  return path.join(cwd || process.cwd(), ".zerone", "skills");
}

export function scanSkillsDir(
  dir: string,
  source: "global" | "zerone" | "project",
): SkillFile[] {
  const skills: SkillFile[] = [];
  if (!fs.existsSync(dir)) return skills;

  function isDirOrSymlinkToDir(p: string, entry: fs.Dirent): boolean {
    return entry.isDirectory() || (entry.isSymbolicLink() && fs.existsSync(p) && fs.statSync(p).isDirectory());
  }

  const skippedDirs: string[] = [];

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      if (!isDirOrSymlinkToDir(fullPath, entry)) continue;

      const level1Path = path.join(fullPath, "SKILL.md");
      if (!fs.existsSync(level1Path)) {
        skippedDirs.push(entry.name);
        continue;
      }

      const content = fs.readFileSync(level1Path, "utf-8");
      const meta = parseSkillFrontMatter(content);
      const name = meta.name?.trim();
      if (!name) {
        skippedDirs.push(entry.name);
        continue;
      }

      const description = meta.description || `Skill: /${name}`;
      skills.push({ name, description, content, source, filePath: level1Path, type: meta.type });
    }
  } catch {
    // ignore read errors
  }

  if (skippedDirs.length > 0) {
    console.warn(`[skill-scanner] Skipped ${skippedDirs.length} directory(ies) without valid SKILL.md name in ${dir}: ${skippedDirs.join(', ')}`);
  }

  return skills;
}
