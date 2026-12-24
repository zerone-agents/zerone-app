import { NextRequest, NextResponse } from "next/server";
import { installCloudPackage } from "@/lib/cloud-skill-installer";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "Invalid installation request" }, { status: 400 });
  return installCloudPackage(body);
}
