import { NextRequest, NextResponse } from "next/server";
import {
  getAgentSkills,
  addAgentSkill,
  setAgentSkillEnabled,
  getAllCloudSkills,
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
  hasDbRecord: boolean;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;

    // 1. Scan all skills from disk
    const yioneDisk = scanSkillsDir(getYioneSkillsDir(), "yione");
    const globalDisk = scanSkillsDir(getGlobalSkillsDir(), "global");

    // 2. Cloud skills DB records (installed skills with hash)
    const cloudRecords = getAllCloudSkills();
    const cloudSkillNames = new Set(cloudRecords.map((r) => r.skillName));

    // 3. Agent's own enable state from DB
    const dbSkills = getAgentSkills(agentId);
    const dbSkillMap = new Map(dbSkills.map((s) => [s.skillName, s.enabled]));

    // 4. Merge all skill sources, dedup by name
    // yione skills: only show if present in cloud_skills DB (legitimately installed)
    // global skills: always show (file-driven, user-managed)
    const skillMap = new Map<string, { name: string; description: string; source: "cloud" | "yione" | "global" }>();

    for (const skill of yioneDisk) {
      if (cloudSkillNames.has(skill.name)) {
        skillMap.set(skill.name, { name: skill.name, description: skill.description, source: "yione" });
      }
    }

    for (const skill of globalDisk) {
      if (!skillMap.has(skill.name)) {
        skillMap.set(skill.name, { name: skill.name, description: skill.description, source: "global" });
      }
    }

    // Also include cloud_skills DB records not on disk (installed but disk-missing)
    for (const rec of cloudRecords) {
      if (!skillMap.has(rec.skillName)) {
        skillMap.set(rec.skillName, { name: rec.skillName, description: `云端技能: ${rec.skillName}`, source: "cloud" });
      }
    }

    // 5. Determine enabled state
    const allSkills: AgentSkillInfo[] = Array.from(skillMap.values()).map((skill) => {
      const dbEnabled = dbSkillMap.get(skill.name);
      if (dbEnabled !== undefined) {
        return { ...skill, enabled: dbEnabled, hasDbRecord: true };
      }
      return { ...skill, enabled: true, hasDbRecord: false };
    });

    allSkills.sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({ skills: allSkills });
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
