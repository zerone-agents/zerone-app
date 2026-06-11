import { NextRequest, NextResponse } from "next/server";
import { listMemoryFootprints } from "@/lib/db/memory-footprints";

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const target = searchParams.get("target");
    const action = searchParams.get("action");
    const limit = searchParams.get("limit");
    const offset = searchParams.get("offset");

    const footprints = listMemoryFootprints({
      target: target as "memory" | "user" | "workspace" | undefined,
      action: action as "add" | "replace" | "remove" | undefined,
      limit: limit ? parseInt(limit, 10) : 50,
      offset: offset ? parseInt(offset, 10) : 0,
    });

    return NextResponse.json({ footprints });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
