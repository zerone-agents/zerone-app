/**
 * Yi-One Agent Definitions
 *
 * Agent system prompts and descriptions are managed by the cloud API.
 * This file only provides local agent IDs for subagent registration.
 */

export const SUBAGENT_IDS = ['bid', 'legal', 'policy', 'hr', 'finance', 'business'];

export function buildSubagentRegistry(extraSkillsMap?: Record<string, string[]>): Record<string, { skills?: string[] }> {
  const registry: Record<string, { skills?: string[] }> = {};
  for (const id of SUBAGENT_IDS) {
    const extra = extraSkillsMap?.[id] ?? [];
    registry[id] = {
      skills: extra.length > 0 ? extra : undefined,
    };
  }
  return registry;
}
