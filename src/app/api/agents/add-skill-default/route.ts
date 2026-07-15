import { NextRequest } from 'next/server';
import { getAllAgentActivationStates, addAgentSkill, getAllAgentConfigs, getAgentConfig } from '@/lib/db';
import { scanSkillsDir, getGlobalSkillsDir, getZeroneSkillsDir } from '@/lib/skill-scanner';

export async function POST(request: NextRequest) {
  try {
    const { skillName } = (await request.json()) as { skillName: string };
    if (!skillName) {
      return Response.json({ error: 'skillName is required' }, { status: 400 });
    }

    // 读取本地技能判断类型
    const allSkills = [...scanSkillsDir(getGlobalSkillsDir(), 'global'), ...scanSkillsDir(getZeroneSkillsDir(), 'zerone')];
    const skill = allSkills.find(s => s.name === skillName);
    const isExpert = skill?.type === 'expert';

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
      addAgentSkill(agentId, skillName, defaultEnabled);
    }

    // 给未激活但有绑定的 agent 添加
    const allConfigs = getAllAgentConfigs();
    for (const cfg of allConfigs) {
      const defaultSkills = (cfg.config as Record<string, unknown>)?.defaultSkills as string[] | undefined;
      if (defaultSkills?.includes(skillName) && !activatedAgentIds.includes(cfg.id)) {
        addAgentSkill(cfg.id, skillName, true); // 绑定的 → enable
      }
    }

    return Response.json({ success: true, agentCount: activatedAgentIds.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal error';
    return Response.json({ error: message }, { status: 500 });
  }
}
