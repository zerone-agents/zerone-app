import type { AgentDefinition, AgentOptions, SkillDefinition } from '@zerone-agent/agent-sdk';
import { filterSkillsByAllowlist } from '@zerone-agent/agent-sdk';
import {
  matchesSkillTool,
  resolve,
  toAvailableSkills,
  type PreparedSkillQuery,
} from '../skill-resolver';

/**
 * Keep user + project AGENTS.md sources while preventing the SDK from
 * redundantly scanning user/project skill directories on createAgent/query.
 * Verified on @zerone-agent/agent-sdk 4.2.10: 0 extra skill directory reads.
 */
export const SDK_SKILL_DISCOVERY_OPTIONS: Pick<AgentOptions, 'settingSources' | 'autoDiscoverSkills'> = {
  settingSources: ['user', 'project'],
  autoDiscoverSkills: false,
};

/**
 * Bind an exact per-agent SkillDefinition list onto an SDK AgentDefinition,
 * enforcing allowedTools/disallowedTools and explicit empty-set isolation.
 */
export function bindSkills(definition: AgentDefinition, skills: SkillDefinition[]): void {
  const caps = definition.capabilities;
  const denied = caps?.disallowedTools?.some(matchesSkillTool)
    || (caps?.allowedTools?.length && !caps.allowedTools.some(matchesSkillTool));
  const selected = denied ? [] : filterSkillsByAllowlist(skills, definition.availableSkills);
  definition.capabilities = { ...caps, skills: selected };
  definition.availableSkills = toAvailableSkills(selected.map(skill => skill.name));
}

/**
 * Resolve exact skills for the main agent and every configured subagent in a
 * single read-only discovery pass (or reuse a validated prepareSkillQuery).
 */
export async function resolveSessionSkills(options: {
  cwd: string;
  mainAgentId?: string;
  subagentIds: readonly string[];
  prepared?: PreparedSkillQuery;
}): Promise<{
  mainSkills: SkillDefinition[];
  skillsForSubagent(id: string): SkillDefinition[];
}> {
  const { cwd, mainAgentId, subagentIds, prepared } = options;
  if (prepared) {
    return {
      mainSkills: prepared.main.skills,
      skillsForSubagent(id: string) {
        return id === mainAgentId ? prepared.main.skills : prepared.resolveAgent(id).skills;
      },
    };
  }
  const snapshot = await resolve({
    cwd,
    agentIds: [mainAgentId, ...subagentIds],
    purpose: 'query',
  });
  const mainSkills = snapshot.resolveAgent(mainAgentId).skills;
  return {
    mainSkills,
    skillsForSubagent(id: string) {
      return id === mainAgentId ? mainSkills : snapshot.resolveAgent(id).skills;
    },
  };
}
