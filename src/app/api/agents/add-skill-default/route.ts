import { resolveSkills } from '@/lib/skill-resolver';
import { NextRequest } from 'next/server';
import { getAllAgentActivationStates, addAgentSkill, getAllAgentConfigs, getAgentConfig, getAllCloudSkills } from '@/lib/db';

export async function POST(request: NextRequest) {
  try {
    const { skillName } = (await request.json()) as { skillName: string };
    if (!skillName) {
      return Response.json({ error: 'skillName is required' }, { status: 400 });
    }

    const installed = (await resolveSkills()).find(skill => skill.isCloud && skill.name === skillName);
    const settingKey = installed?.settingKey ?? skillName;
    const isExpert = getAllCloudSkills().some(
      (skill) => skill.skillName === skillName && skill.type === 'expert',
    );

    const states = getAllAgentActivationStates();
    const activatedAgentIds = Object.entries(states)
      .filter(([, isActive]) => isActive)
      .map(([agentId]) => agentId);

    // 给所有已激活 agent 添加
    for (const agentId of activatedAgentIds) {
      const agentConfig = getAgentConfig(agentId);
      const defaultSkills = (agentConfig?.config as Record<string, unknown> | undefined)?.defaultSkills as string[] | undefined;
      const isBound = defaultSkills?.includes(skillName) ?? false;

      // 社区/自定义 → enable，专家 → 绑定的 enable，未绑定的 disable
      const defaultEnabled = isExpert ? isBound : true;
      addAgentSkill(agentId, settingKey, defaultEnabled);
    }

    // 给未激活但有绑定的 agent 添加
    const allConfigs = getAllAgentConfigs();
    for (const cfg of allConfigs) {
      const defaultSkills = (cfg.config as Record<string, unknown>)?.defaultSkills as string[] | undefined;
      if (defaultSkills?.includes(skillName) && !activatedAgentIds.includes(cfg.id)) {
        addAgentSkill(cfg.id, settingKey, true); // 绑定的 → enable
      }
    }

    return Response.json({ success: true, agentCount: activatedAgentIds.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal error';
    return Response.json({ error: message }, { status: 500 });
  }
}
