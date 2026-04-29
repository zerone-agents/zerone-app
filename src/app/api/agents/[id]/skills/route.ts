import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import { getAgentSkills, addAgentSkill, setAgentSkillEnabled } from "@/lib/db";
import { parseSkillFrontMatter } from "@/lib/skill-parser";

interface LocalSkill {
  name: string;
  description: string;
  enabled: boolean;
}

function getGlobalSkillsDir(): string {
  return path.join(os.homedir(), ".openagent", "skills");
}

function getYioneSkillsDir(): string {
  return path.join(os.homedir(), ".yione", "skills");
}

function scanSkillsFromDir(dir: string): Array<{ name: string; description: string }> {
  const skills: Array<{ name: string; description: string }> = [];
  if (!fs.existsSync(dir)) return skills;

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
        skills.push({
          name: meta.name || entry.name,
          description: meta.description || `Skill: ${meta.name || entry.name}`,
        });
      }
    }
  } catch {
    // ignore
  }
  return skills;
}

function scanGlobalSkills(): Array<{ name: string; description: string }> {
  const globalSkills = scanSkillsFromDir(getGlobalSkillsDir());
  const yioneSkills = scanSkillsFromDir(getYioneSkillsDir());

  const yioneNames = new Set(yioneSkills.map(s => s.name));
  const dedupedGlobal = globalSkills.filter(s => !yioneNames.has(s.name));

  return [...yioneSkills, ...dedupedGlobal];
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;
    const dbSkills = getAgentSkills(agentId);
    const dbSkillMap = new Map(dbSkills.map(s => [s.skillName, s.enabled]));
    const allSkills = scanGlobalSkills();

    const result: LocalSkill[] = allSkills.map(skill => ({
      name: skill.name,
      description: skill.description,
      enabled: dbSkillMap.get(skill.name) ?? false,
    }));

    result.sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return NextResponse.json({ skills: result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load agent skills" },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;
    const body = await request.json();
    const { skillName, enabled } = body as { skillName: string; enabled: boolean };

    if (!skillName || typeof enabled !== "boolean") {
      return NextResponse.json(
        { error: "skillName (string) and enabled (boolean) are required" },
        { status: 400 }
      );
    }

    if (enabled) {
      addAgentSkill(agentId, skillName);
    } else {
      setAgentSkillEnabled(agentId, skillName, false);
    }

    return NextResponse.json({ success: true, agentId, skillName, enabled });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update agent skill" },
      { status: 500 }
    );
  }
}
