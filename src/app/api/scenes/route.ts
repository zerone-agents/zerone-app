import { NextRequest, NextResponse } from "next/server";

const SCENES_BACKEND_URL =
  process.env.AUTH_BACKEND_URL || "https://oauth.yioneai.cn";

export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get("authorization");
    if (!authHeader) {
      return NextResponse.json(
        { error: "Authorization header required" },
        { status: 401 }
      );
    }

    const url = new URL(`${SCENES_BACKEND_URL}/api/v1/scenes`);
    const agentId = request.nextUrl.searchParams.get("agentId");
    if (agentId) {
      url.searchParams.set("agentId", agentId);
    }

    const res = await fetch(url.toString(), {
      headers: { Authorization: authHeader },
    });

    if (!res.ok) {
      return NextResponse.json(
        { error: `Backend returned ${res.status}` },
        { status: res.status }
      );
    }

    const data = await res.json();
    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to fetch scenes",
      },
      { status: 500 }
    );
  }
}
