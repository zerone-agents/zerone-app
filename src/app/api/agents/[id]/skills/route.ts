import { NextRequest, NextResponse } from "next/server";
import {
  getAgentSkills,
  addAgentSkill,
  setAgentSkillEnabled,
} from "@/lib/db";
import {
  getGlobalSkillsDir,
  getYioneSkillsDir,
  scanSkillsDir,
} from "@/lib/skill-scanner";

interface AgentSkillInfo {
  name: string;
  description: string;
  enabled: boolean;
  source: "cloud" | "yione" | "global";
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;
    const searchParams = request.nextUrl.searchParams;
    const cloudSkillsParam = searchParams.get("cloudSkills") || "";
    const cloudSkillNames = cloudSkillsParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    // 1. Custom skills: scan ~/.openagent/skills (file-driven)
    const globalSkills = scanSkillsDir(getGlobalSkillsDir(), "global");

    // 2. Get DB state
    const dbSkills = getAgentSkills(agentId);
    const dbSkillMap = new Map(dbSkills.map((s) => [s.skillName, s.enabled]));

    // 3. YiOne/community/expert skills: DB-driven, verify on disk
    // Build a map of SKILL.md name → directory info from ~/.yione/skills/
    const yioneDiskSkills = scanSkillsDir(getYioneSkillsDir(), "yione");
    const yioneDiskMap = new Map(yioneDiskSkills.map((s) => [s.name, s]));

    const yioneSkillsFromDB: AgentSkillInfo[] = [];
    for (const dbSkill of dbSkills) {
      const diskSkill = yioneDiskMap.get(dbSkill.skillName);
      if (diskSkill) {
        yioneSkillsFromDB.push({
          name: diskSkill.name,
          description: diskSkill.description,
          enabled: dbSkill.enabled,
          source: "yione",
        });
      }
    }

    // 4. Custom skills: file-driven, auto-add to DB
    const globalResult: AgentSkillInfo[] = globalSkills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      enabled: dbSkillMap.get(skill.name) ?? true,
      source: "global" as const,
    }));

    // 5. Auto-sync cloud skills to DB if not present (default enabled=false)
    for (const skillName of cloudSkillNames) {
      if (!dbSkillMap.has(skillName)) {
        addAgentSkill(agentId, skillName, false);
      }
    }

    const cloudSkillsResult: AgentSkillInfo[] = cloudSkillNames.map((name) => ({
      name,
      description: `云端技能: ${name}`,
      enabled: dbSkillMap.get(name) ?? false,
      source: "cloud",
    }));

    return NextResponse.json({
      cloudSkills: cloudSkillsResult,
      localSkills: [...yioneSkillsFromDB, ...globalResult],
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load agent skills" },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;
    const body = await request.json() as { skillName: string; enabled: boolean };
    const { skillName, enabled } = body;

    if (!skillName || typeof enabled !== "boolean") {
      return NextResponse.json(
        { error: "Invalid request body; expected { skillName: string, enabled: boolean }" },
        { status: 400 }
      );
    }

    // Ensure skill exists in DB before toggling
    const dbSkills = getAgentSkills(agentId);
    const exists = dbSkills.some((s) => s.skillName === skillName);
    if (!exists) {
      addAgentSkill(agentId, skillName);
    }

    setAgentSkillEnabled(agentId, skillName, enabled);

    // Verify write
    const afterSkills = getAgentSkills(agentId);
    const afterSkill = afterSkills.find((s) => s.skillName === skillName);
    console.log('[agent-skills] POST toggle:', { agentId, skillName, enabled, written: !!afterSkill, actualEnabled: afterSkill?.enabled });

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update skill" },
      { status: 500 }
    );
  }
}
