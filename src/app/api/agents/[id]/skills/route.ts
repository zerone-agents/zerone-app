import { NextRequest, NextResponse } from "next/server";
import {
  getAgentConfig,
  wasCloudSkillUninstalled,
  getAgentSkills,
  addAgentSkill,
  setAgentSkillEnabled,
} from "@/lib/db";
import { resolveSkills } from "@/lib/skill-resolver";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;
    const skills = await resolveSkills({ agentId, enabledOnly: false });
    const defaults = getAgentConfig(agentId)?.config.defaultSkills;
    const restorable = Array.isArray(defaults)
      ? [...new Set(defaults)].filter(name => typeof name === "string" && wasCloudSkillUninstalled(name))
      : [];
    return NextResponse.json({ skills, restorable });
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
