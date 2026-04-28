import { NextRequest, NextResponse } from "next/server";
import { setAgentActivationState, addAgentSkill } from "@/lib/db";
import { agents } from "@/lib/agent-catalog";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;
    
    // Find agent config
    const agent = agents.find(a => a.id === agentId);
    if (!agent) {
      return NextResponse.json(
        { error: "Agent not found" },
        { status: 404 }
      );
    }

    // Activate agent
    setAgentActivationState(agentId, true);

    // Add default skills
    const installedSkills: string[] = [];
    const failedSkills: string[] = [];
    
    for (const skillName of agent.defaultSkills) {
      try {
        addAgentSkill(agentId, skillName);
        installedSkills.push(skillName);
      } catch {
        failedSkills.push(skillName);
      }
    }

    return NextResponse.json({
      success: true,
      agentId,
      installedSkills,
      failedSkills,
      totalSkills: agent.defaultSkills.length,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to activate agent" },
      { status: 500 }
    );
  }
}
