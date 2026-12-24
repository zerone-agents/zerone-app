import { NextRequest, NextResponse } from "next/server";
import { discoverSkills } from "@/lib/skill-resolver";

export async function GET(request: NextRequest) {
  try {
    const agentIdsParam = request.nextUrl.searchParams.get("agentIds") || "";
    const agentIds = agentIdsParam.split(",").map((s) => s.trim()).filter(Boolean);

    const result: Record<string, string[]> = {};

    const inventory = await discoverSkills();
    for (const agentId of new Set(agentIds)) {
      const { rows } = inventory.resolve(agentId);
      result[agentId] = [...new Set(rows.filter(row => row.effective).map(row => row.settingKey))];
    }

    return NextResponse.json({ skills: result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skill counts" },
      { status: 500 }
    );
  }
}
