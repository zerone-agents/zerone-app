import { NextRequest, NextResponse } from "next/server";
import { startSkillAutoAdder } from "@/lib/skill-auto-add";
import { resolveSkills } from "@/lib/skill-resolver";

export async function GET(request: NextRequest) {
  try {
    startSkillAutoAdder();
    const scope = request.nextUrl.searchParams.get("scope") || "global";
    const cwd = request.nextUrl.searchParams.get("cwd") || undefined;
    const agentId = request.nextUrl.searchParams.get("agent_id") || undefined;

    if (scope !== "global" && scope !== "all") {
      return NextResponse.json(
        { error: "Invalid scope; expected 'global' or 'all'" },
        { status: 400 }
      );
    }

    if (scope === "all" && !cwd) {
      return NextResponse.json(
        { error: "cwd is required when scope=all" },
        { status: 400 }
      );
    }

    const enabledOnly = !!agentId;
    const skills = resolveSkills({
      agentId: agentId || undefined,
      cwd: scope === "all" ? cwd : undefined,
      enabledOnly,
      includeContent: true,
    }).filter((s) => s.content);

    return NextResponse.json({ skills });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skills" },
      { status: 500 }
    );
  }
}
