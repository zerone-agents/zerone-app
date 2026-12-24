import { NextResponse } from "next/server";
import { discoverZeronePackages } from "@/lib/skill-discovery";
import { isCloudDirectory } from "@/lib/skill-installation";
import { getAllCloudSkills } from "@/lib/db";

export async function GET() {
  try {
    const packages = await discoverZeronePackages();
    const skills = getAllCloudSkills().filter(s => packages.has(s.skillName) && isCloudDirectory(s));
    return NextResponse.json({
      skills: skills.map((s) => ({
        name: s.skillName,
        fileHash: s.fileHash,
        installedAt: s.installedAt,
        updatedAt: s.updatedAt,
      })),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load installed skills" },
      { status: 500 }
    );
  }
}
