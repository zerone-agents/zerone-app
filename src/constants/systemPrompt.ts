/**
 * Yi-One Agent Definitions
 *
 * Agent system prompts, descriptions, and subagent IDs are managed by the cloud API.
 */

export function buildSubagentRegistry(extraSkillsMap?: Record<string, string[]>): Record<string, { skills?: string[] }> {
  const registry: Record<string, { skills?: string[] }> = {};
  if (!extraSkillsMap) return registry;
  for (const [id, skills] of Object.entries(extraSkillsMap)) {
    registry[id] = {
      skills: skills.length > 0 ? skills : undefined,
    };
  }
  return registry;
}
