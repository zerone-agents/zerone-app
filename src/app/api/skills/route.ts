import { NextRequest, NextResponse } from "next/server";
import { getAgentSkills, getAllCloudSkills } from "@/lib/db";
import { startSkillAutoAdder } from "@/lib/skill-auto-add";
import {
  getGlobalSkillsDir,
  getYioneSkillsDir,
  getProjectSkillsDir,
  scanSkillsDir,
} from "@/lib/skill-scanner";
import type { SkillFile } from "@/lib/skill-scanner";

export async function GET(request: NextRequest) {
  try {
    startSkillAutoAdder();
    const scope = request.nextUrl.searchParams.get("scope") || "global";
    const cwd = request.nextUrl.searchParams.get("cwd") || undefined;
    const agentId = request.nextUrl.searchParams.get("agent_id") || undefined;

    if (scope !== "global" && scope !== "all") {
      return NextResponse.json(
        { error: "Invalid scope; expected 'global' or 'all'" },
        { status: 400 }
      );
    }

    if (scope === "all" && !cwd) {
      return NextResponse.json(
        { error: "cwd is required when scope=all" },
        { status: 400 }
      );
    }

    // 1. Custom skills: scan ~/.openagent/skills (file-driven)
    let globalSkills = scanSkillsDir(getGlobalSkillsDir(), "global");
    console.log('[skills-api] globalSkills:', globalSkills.length, 'yione disk:', scanSkillsDir(getYioneSkillsDir(), "yione").length, 'cloud DB:', getAllCloudSkills().length);

    // 2. YiOne skills: DB-driven
    // Scan all yione skills from disk, intersect with cloud_skills DB records
    const allYioneDisk = scanSkillsDir(getYioneSkillsDir(), "yione");
    const cloudSkillNames = new Set(getAllCloudSkills().map((r) => r.skillName));
    const yioneSkills = allYioneDisk.filter((s) => cloudSkillNames.has(s.name));

    // 3. Filter global skills by agent DB config if agent_id is specified
    if (agentId) {
      const agentSkills = getAgentSkills(agentId);
      const enabledSkillNames = new Set(agentSkills.filter(s => s.enabled).map(s => s.skillName));
      globalSkills = globalSkills.filter(skill => enabledSkillNames.has(skill.name));
    }

    let all: SkillFile[] = [];

    // 4. Scan project skills (not restricted by allowlist)
    if (scope === "all" && cwd) {
      const projectSkills = scanSkillsDir(getProjectSkillsDir(cwd!), "project");
      const projectNames = new Set(projectSkills.map((s) => s.name));
      const dedupedYione = yioneSkills.filter((s) => !projectNames.has(s.name));
      const yioneNames = new Set(yioneSkills.map((s) => s.name));
      const dedupedGlobal = globalSkills.filter((s) => !projectNames.has(s.name) && !yioneNames.has(s.name));
      all = [...projectSkills, ...dedupedYione, ...dedupedGlobal];
    } else {
      const yioneNames = new Set(yioneSkills.map((s) => s.name));
      const dedupedGlobal = globalSkills.filter((s) => !yioneNames.has(s.name));
      all = [...yioneSkills, ...dedupedGlobal];
    }

    all.sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({ skills: all });
  } catch (error) {
    console.error('[skills-api] Error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load skills" },
      { status: 500 }
    );
  }
}
