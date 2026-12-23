import { NextRequest, NextResponse } from 'next/server';
import { addAgentSkill, getAgentConfig, getAllCloudSkills, wasCloudSkillUninstalled } from '@/lib/db';
import { resolveSkills } from '@/lib/skill-resolver';

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: agentId } = await params;
    const agentConfig = getAgentConfig(agentId);
    if (!agentConfig) {
      return NextResponse.json({ error: 'Agent configuration not found' }, { status: 404 });
    }

    const config = agentConfig.config as Record<string, unknown>;
    const defaultSkills = new Set(
      Array.isArray(config.defaultSkills) ? config.defaultSkills.filter((skill): skill is string => typeof skill === 'string') : [],
    );
    const cloudTypes = new Map(getAllCloudSkills().map((skill) => [skill.skillName, skill.type]));
    const availableSkills = await resolveSkills({ agentId, enabledOnly: false });
    const cloudKeys = new Map(availableSkills.filter(s => s.isCloud).map(s => [s.name, s.settingKey]));
    const enabledSkillNames = new Set([...defaultSkills]
      .filter(name => !wasCloudSkillUninstalled(name))
      .map(name => cloudKeys.get(name) ?? name));

    for (const skill of availableSkills) {
      if (!skill.isCloud || cloudTypes.get(skill.name) !== 'expert') {
        enabledSkillNames.add(skill.settingKey);
      }
    }

    for (const skillName of enabledSkillNames) {
      addAgentSkill(agentId, skillName, true);
    }

    return NextResponse.json({ success: true, initialized: enabledSkillNames.size });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to initialize agent skills' },
      { status: 500 },
    );
  }
}
