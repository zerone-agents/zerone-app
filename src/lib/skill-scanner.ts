import fs from "fs";
import path from "path";
import os from "os";
import { parseSkillFrontMatter } from "./skill-parser";

export interface SkillFile {
  name: string;
  description: string;
  content: string;
  source: "global" | "yione" | "project";
  filePath: string;
  type?: string;
}

export function getGlobalSkillsDir(): string {
  return path.join(os.homedir(), ".openagent", "skills");
}

export function getYioneSkillsDir(): string {
  return path.join(os.homedir(), ".yione", "skills");
}

export function getProjectSkillsDir(cwd?: string): string {
  return path.join(cwd || process.cwd(), ".openagent", "skills");
}

export function scanSkillsDir(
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
        skills.push({ name, description, content, source, filePath: level1Path, type: meta.type });
      }
    }
  } catch {
    // ignore read errors
  }
  return skills;
}
