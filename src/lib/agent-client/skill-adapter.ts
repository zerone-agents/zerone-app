import type { AgentDefinition, AgentOptions, SkillDefinition } from '@zerone-agent/agent-sdk';
import { filterSkillsByAllowlist } from '@zerone-agent/agent-sdk';
import {
  matchesSkillTool,
  resolveSkillSnapshot,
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
export function filterBoundSkills(
  definition: Pick<AgentDefinition, 'capabilities' | 'availableSkills'>,
  skills: SkillDefinition[],
): SkillDefinition[] {
  const caps = definition.capabilities;
  const denied = caps?.disallowedTools?.some(matchesSkillTool)
    || (caps?.allowedTools?.length && !caps.allowedTools.some(matchesSkillTool));
  return denied ? [] : filterSkillsByAllowlist(skills, definition.availableSkills);
}

export function bindSkills(definition: AgentDefinition, skills: SkillDefinition[]): void {
  const selected = filterBoundSkills(definition, skills);
  definition.capabilities = { ...definition.capabilities, skills: selected };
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
  const resolveAgent = prepared
    ? prepared.resolveAgent
    : (await resolveSkillSnapshot({
      cwd,
      agentIds: [mainAgentId, ...subagentIds],
      purpose: 'query',
    })).resolveAgent;
  const mainSkills = prepared ? prepared.main.skills : resolveAgent(mainAgentId).skills;
  return {
    mainSkills,
    skillsForSubagent(id: string) {
      return id === mainAgentId ? mainSkills : resolveAgent(id).skills;
    },
  };
}
