import { NextRequest } from 'next/server';
import { getAllAgentActivationStates, addAgentSkill, getAllAgentConfigs } from '@/lib/db';

export async function POST(request: NextRequest) {
  try {
    const { skillName } = (await request.json()) as { skillName: string };
    if (!skillName) {
      return Response.json({ error: 'skillName is required' }, { status: 400 });
    }

    const states = getAllAgentActivationStates();
    const activatedAgentIds = Object.entries(states)
      .filter(([, isActive]) => isActive)
      .map(([agentId]) => agentId);

    for (const agentId of activatedAgentIds) {
      addAgentSkill(agentId, skillName);
    }

    const allConfigs = getAllAgentConfigs();
    for (const cfg of allConfigs) {
      const defaultSkills = (cfg.config as Record<string, unknown>)?.defaultSkills as string[] | undefined;
      if (defaultSkills?.includes(skillName) && !activatedAgentIds.includes(cfg.id)) {
        addAgentSkill(cfg.id, skillName);
      }
    }

    return Response.json({ success: true, agentCount: activatedAgentIds.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal error';
    return Response.json({ error: message }, { status: 500 });
  }
}
