import { NextRequest, NextResponse } from "next/server";
import { setAgentActivationState } from "@/lib/db";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;
    
    setAgentActivationState(agentId, false);

    return NextResponse.json({
      success: true,
      agentId,
      message: "Agent deactivated",
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to deactivate agent" },
      { status: 500 }
    );
  }
}
