import { NextRequest, NextResponse } from "next/server";
import {
  ensureAgentMemoryFiles,
  readAgentMemory,
  writeAgentMemory,
} from "@/lib/memory-scanner";

export async function GET(request: NextRequest) {
  try {
    const agentId = request.nextUrl.searchParams.get("agentId");
    if (!agentId) {
      return NextResponse.json(
        { error: "agentId is required" },
        { status: 400 }
      );
    }

    ensureAgentMemoryFiles(agentId);

    const memory = readAgentMemory(agentId, "memory");
    const user = readAgentMemory(agentId, "user");

    return NextResponse.json({ memory, user });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    const { agentId, target, content } = body;

    if (!agentId || !target || typeof content !== "string") {
      return NextResponse.json(
        { error: "agentId, target, and content are required" },
        { status: 400 }
      );
    }

    if (target !== "memory" && target !== "user") {
      return NextResponse.json(
        { error: "target must be 'memory' or 'user'" },
        { status: 400 }
      );
    }

    writeAgentMemory(agentId, target, content);

    return NextResponse.json({ success: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
