import { NextRequest, NextResponse } from "next/server";
import { resolveSkills } from "@/lib/skill-resolver";

export async function GET(request: NextRequest) {
  try {
    const agentId = request.nextUrl.searchParams.get("agent_id") || undefined;

    const enabledOnly = !!agentId;
    const skills = (await resolveSkills({
      agentId: agentId || undefined,
      enabledOnly,
      includeContent: true,
      view: request.nextUrl.searchParams.get('scope') === 'global' ? 'settings' : 'invocation',
    })).filter((s) => s.content);

    return NextResponse.json({ skills });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skills" },
      { status: 500 }
    );
  }
}
