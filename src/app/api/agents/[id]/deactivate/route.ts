import { NextRequest, NextResponse } from "next/server";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;

    return NextResponse.json({
      success: true,
      agentId,
      message: "Agent deactivation is managed by skill installation status",
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to deactivate agent" },
      { status: 500 }
    );
  }
}
