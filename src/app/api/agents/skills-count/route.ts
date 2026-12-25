import { NextRequest, NextResponse } from "next/server";
import { resolveSkillSnapshot } from "@/lib/skill-resolver";

export async function GET(request: NextRequest) {
  try {
    const agentIdsParam = request.nextUrl.searchParams.get("agentIds") || "";
    const agentIds = agentIdsParam.split(",").map((s) => s.trim()).filter(Boolean);

    const snapshot = await resolveSkillSnapshot({ agentIds, purpose: 'counts' });

    return NextResponse.json({ skills: snapshot.counts });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skill counts" },
      { status: 500 }
    );
  }
}
