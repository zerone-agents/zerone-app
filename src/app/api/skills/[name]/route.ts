import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import os from "os";
import { getAgentsUsingSkill, removeSkillFromAllAgents } from "@/lib/db";

function getGlobalSkillsDir(): string {
  return path.join(os.homedir(), ".openagent", "skills");
}

function getZeroneSkillsDir(): string {
  return path.join(os.homedir(), ".zerone", "skills");
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const { name } = await params;
    
    // 1. Check if skill is being used by agents
    const agentsUsingSkill = getAgentsUsingSkill(name);
    
    // 2. Remove skill from all agents
    if (agentsUsingSkill.length > 0) {
      removeSkillFromAllAgents(name);
    }
    
    // 3. Delete skill directory (check both .openagent and .zerone)
    const skillsDirs = [getGlobalSkillsDir(), getZeroneSkillsDir()];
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
    const agentsUsingSkill = getAgentsUsingSkill(name);
    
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
