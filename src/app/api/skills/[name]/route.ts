import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import { resolveSkills } from "@/lib/skill-resolver";
import { getAgentsUsingSkill, removeSkillFromAllAgents } from "@/lib/db";

function getGlobalSkillsDir(): string {
  return path.join(os.homedir(), ".agents", "skills");
}

function getZeroneSkillsDir(): string {
  return path.join(os.homedir(), ".zerone", "skills");
}

async function cloudSettingKey(name: string) {
  return (await resolveSkills()).find(skill => skill.isCloud && skill.name === name)?.settingKey;
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const { name } = await params;
    
    const cloudKey = await cloudSettingKey(name);
    const agentsUsingSkill = getAgentsUsingSkill(cloudKey ?? name);
    
    // 2. Remove skill from all agents
    if (agentsUsingSkill.length > 0) {
      removeSkillFromAllAgents(cloudKey ?? name);
    }
    
    // Removing a cloud package must not delete a same-named local installation.
    const skillsDirs = cloudKey ? [getZeroneSkillsDir()] : [getGlobalSkillsDir(), getZeroneSkillsDir()];
    for (const skillsDir of skillsDirs) {
      const skillDir = path.join(skillsDir, name);
      if (fs.existsSync(skillDir)) {
        fs.rmSync(skillDir, { recursive: true, force: true });
      }
    }
    
    return NextResponse.json({ 
      success: true, 
      skillName: name,
      removedFromAgents: agentsUsingSkill 
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to uninstall skill" },
      { status: 500 }
    );
  }
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const { name } = await params;
    const agentsUsingSkill = getAgentsUsingSkill((await cloudSettingKey(name)) ?? name);
    
    return NextResponse.json({ 
      skillName: name,
      agents: agentsUsingSkill 
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to check skill usage" },
      { status: 500 }
    );
  }
}
