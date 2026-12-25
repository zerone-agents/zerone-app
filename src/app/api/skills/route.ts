import { NextRequest, NextResponse } from "next/server";
import { getSession } from '@/lib/db';
import { resolveWorkingDirectory } from '@/lib/working-directory';
import { resolveSkills } from "@/lib/skill-resolver";

export async function GET(request: NextRequest) {
  try {
    const agentId = request.nextUrl.searchParams.get("agent_id") || undefined;

    const global = request.nextUrl.searchParams.get('scope') === 'global';
    const session = request.nextUrl.searchParams.get('sessionId');
    const active = session ? getSession(session) : undefined;
    const requested = active?.sdk_cwd || active?.working_directory || active?.workspace_directory || request.nextUrl.searchParams.get('cwd');
    const cwd = !global && requested ? resolveWorkingDirectory([{ path: requested, source: 'requested' }]).path : undefined;
    const skills = (await resolveSkills({
      agentId: agentId || undefined,
      cwd,
      includeContent: global,
      view: global ? 'settings' : 'invocation',
    })).filter((s) => !global || s.content);

    return NextResponse.json({ skills });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skills" },
      { status: 500 }
    );
  }
}
