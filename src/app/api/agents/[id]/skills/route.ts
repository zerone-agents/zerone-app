import { NextRequest, NextResponse } from "next/server";
import {
  getAgentConfig,
  wasCloudSkillUninstalled,
} from "@/lib/db";
import { applySkillPreference } from '@/lib/skill-preferences';
import { resolveSkillView } from "@/lib/skill-resolver";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;
    const view = await resolveSkillView({ agentId, enabledOnly: false });
    const defaults = getAgentConfig(agentId)?.config.defaultSkills;
    const restorable = Array.isArray(defaults)
      ? [...new Set(defaults)].filter(name => typeof name === "string" && wasCloudSkillUninstalled(name))
      : [];
    return NextResponse.json({ ...view, restorable });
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
    const { skillName, enabled, expected } = await request.json();
    if (typeof skillName !== 'string' || !skillName || (enabled !== null && typeof enabled !== 'boolean')) {
      return NextResponse.json({ error: 'Invalid skill preference' }, { status: 400 });
    }
    if (!await applySkillPreference(agentId, skillName, enabled, expected)) {
      return NextResponse.json({ error: 'Skill or preference changed' }, { status: 409 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update skill" },
      { status: 500 }
    );
  }
}
