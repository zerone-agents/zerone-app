import { NextRequest, NextResponse } from "next/server";
import { getAgentSkills } from "@/lib/db";

export async function GET(request: NextRequest) {
  try {
    const agentIdsParam = request.nextUrl.searchParams.get("agentIds") || "";
    const agentIds = agentIdsParam.split(",").map((s) => s.trim()).filter(Boolean);

    const result: Record<string, string[]> = {};

    for (const agentId of agentIds) {
      const dbSkills = getAgentSkills(agentId);
      const enabledSkills = dbSkills.filter((s) => s.enabled).map((s) => s.skillName);
      result[agentId] = enabledSkills;
    }

    return NextResponse.json({ skills: result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skill counts" },
      { status: 500 }
    );
  }
}
