export function getSkillToolSummary(toolName: string, input: unknown): string | null {
  if (toolName.toLowerCase() !== 'skill') return null;
  if (!input || typeof input !== 'object') return toolName;

  const skill = (input as Record<string, unknown>).skill;
  return typeof skill === 'string' && skill.length > 0 ? skill : toolName;
}
