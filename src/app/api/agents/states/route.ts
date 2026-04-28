import { NextResponse } from "next/server";
import { getAllAgentActivationStates } from "@/lib/db";

export async function GET() {
  try {
    const states = getAllAgentActivationStates();
    return NextResponse.json({ states });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to get agent states" },
      { status: 500 }
    );
  }
}
