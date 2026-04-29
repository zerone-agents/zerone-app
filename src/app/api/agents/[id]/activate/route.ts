import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import { AGENT_DEFAULT_SKILLS } from "@/lib/agent-default-skills";
import { addAgentSkill } from "@/lib/db";

const SKILLS_BASE_URL = "https://cos.yioneai.cn/expert-skills";

interface VersionEntry {
  file_name: string;
  version: string;
}

function getYioneSkillsDir(): string {
  return path.join(os.homedir(), ".yione", "skills");
}

async function installSkill(skillName: string): Promise<{ installed: boolean; version?: string; error?: string }> {
  const skillsDir = getYioneSkillsDir();

  if (!fs.existsSync(skillsDir)) {
    fs.mkdirSync(skillsDir, { recursive: true });
  }

  const skillDir = path.join(skillsDir, skillName);
  if (fs.existsSync(path.join(skillDir, "SKILL.md"))) {
    return { installed: true, version: "already-installed" };
  }

  const versionUrl = `${SKILLS_BASE_URL}/${skillName}/version.json`;
  let versionRes: Response;
  try {
    versionRes = await fetch(versionUrl);
  } catch {
    return { installed: false, error: `Failed to fetch version.json for ${skillName}` };
  }

  if (!versionRes.ok) {
    return { installed: false, error: `version.json not found for ${skillName} (${versionRes.status})` };
  }

  const versions = (await versionRes.json()) as VersionEntry[];
  if (!versions || versions.length === 0) {
    return { installed: false, error: `No versions available for ${skillName}` };
  }

  const latest = versions[0];
  const zipUrl = `${SKILLS_BASE_URL}/${skillName}/${latest.file_name}`;

  const zipRes = await fetch(zipUrl);
  if (!zipRes.ok) {
    return { installed: false, error: `Failed to download ${latest.file_name} (${zipRes.status})` };
  }

  const zipBuffer = Buffer.from(await zipRes.arrayBuffer());

  const tmpDir = path.join(os.tmpdir(), `yione-skill-install-${skillName}-${Date.now()}`);
  const tmpZipPath = path.join(tmpDir, latest.file_name);
  const tmpExtractDir = path.join(tmpDir, "extracted");

  try {
    fs.mkdirSync(tmpExtractDir, { recursive: true });
    fs.writeFileSync(tmpZipPath, zipBuffer);

    const extractZip = (await import("extract-zip")).default;
    await extractZip(tmpZipPath, { dir: tmpExtractDir });

    const extractedEntries = fs.readdirSync(tmpExtractDir).filter(e => !e.startsWith("__MACOSX"));
    let extractedSkillDir = tmpExtractDir;
    if (extractedEntries.length === 1 && fs.statSync(path.join(tmpExtractDir, extractedEntries[0])).isDirectory()) {
      extractedSkillDir = path.join(tmpExtractDir, extractedEntries[0]);
    }

    if (fs.existsSync(skillDir)) {
      fs.rmSync(skillDir, { recursive: true, force: true });
    }
    fs.cpSync(extractedSkillDir, skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, ".version"), latest.version);

    return { installed: true, version: latest.version };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params;

    const defaultSkills = AGENT_DEFAULT_SKILLS[agentId];
    if (!defaultSkills) {
      return NextResponse.json(
        { error: "Agent not found" },
        { status: 404 }
      );
    }

    const installedSkills: string[] = [];
    const failedSkills: Array<{ name: string; error: string }> = [];

    for (const skillName of defaultSkills) {
      const result = await installSkill(skillName);
      if (result.installed) {
        addAgentSkill(agentId, skillName);
        installedSkills.push(`${skillName}@${result.version}`);
      } else {
        failedSkills.push({ name: skillName, error: result.error || "Unknown error" });
      }
    }

    return NextResponse.json({
      success: true,
      agentId,
      installedSkills,
      failedSkills,
      totalSkills: defaultSkills.length,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to activate agent" },
      { status: 500 }
    );
  }
}
