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

    // 1. Scan local skills
    const globalSkills = scanSkillsDir(getGlobalSkillsDir(), "global");
    const yioneSkills = scanSkillsDir(getYioneSkillsDir(), "yione");
    const yioneNames = new Set(yioneSkills.map((s) => s.name));
    const dedupedGlobal = globalSkills.filter((s) => !yioneNames.has(s.name));
    const localSkills = [...yioneSkills, ...dedupedGlobal];

    // 2. Get DB state
    const dbSkills = getAgentSkills(agentId);
    const dbSkillMap = new Map(dbSkills.map((s) => [s.skillName, s.enabled]));

    // 3. Auto-sync cloud skills to DB if not present (default enabled=false)
    for (const skillName of cloudSkillNames) {
      if (!dbSkillMap.has(skillName)) {
        addAgentSkill(agentId, skillName, false); // 云端技能默认 disable，由安装/激活流程控制
        dbSkillMap.set(skillName, false);
      }
    }

    // 4. Build response
    const cloudSkills: AgentSkillInfo[] = cloudSkillNames.map((name) => ({
      name,
      description: `云端技能: ${name}`,
      enabled: dbSkillMap.get(name) ?? false,
      source: "cloud",
    }));

    const localSkillsResult: AgentSkillInfo[] = localSkills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      enabled: dbSkillMap.get(skill.name) ?? false,
      source: skill.source as "yione" | "global",
    }));

    return NextResponse.json({
      cloudSkills,
      localSkills: localSkillsResult,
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

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update skill" },
      { status: 500 }
    );
  }
}
