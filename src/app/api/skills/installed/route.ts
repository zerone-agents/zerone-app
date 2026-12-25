import { NextResponse } from "next/server";
import { resolveInstalledCloudSkills } from "@/lib/skill-resolver";

export async function GET() {
  try {
    const { installedPackages } = await resolveInstalledCloudSkills();
    return NextResponse.json({ skills: installedPackages });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load installed skills" },
      { status: 500 }
    );
  }
}
