export const MEMORY_LIMIT = 22000;
export const USER_LIMIT = 1375;
export const WORKSPACE_MEMORY_LIMIT = 10000;

function formatMemoryXml(
  agentName: string,
  content: string,
  limit: number,
): string {
  const used = content.length;
  const percentage = Math.min(100, Math.round((used / limit) * 100));

  return [
    `<memory agent="${agentName}" usage="${percentage}%" chars="${used}/${limit}">`,
    content || '(empty)',
    '</memory>',
  ].join('\n');
}

function formatUserProfileXml(
  agentName: string,
  content: string,
  limit: number,
): string {
  const used = content.length;
  const percentage = Math.min(100, Math.round((used / limit) * 100));

  return [
    `<user_profile agent="${agentName}" usage="${percentage}%" chars="${used}/${limit}">`,
    content || '(empty)',
    '</user_profile>',
  ].join('\n');
}

function formatWorkspaceMemoryXml(
  content: string,
  limit: number,
): string {
  const used = content.length;
  const percentage = Math.min(100, Math.round((used / limit) * 100));

  return [
    `<workspace_memory usage="${percentage}%" chars="${used}/${limit}">`,
    content || '(empty)',
    '</workspace_memory>',
  ].join('\n');
}

export function renderSnapshot(
  agentName: string,
  memoryContent: string,
  userContent: string,
  workspaceContent?: string,
): string {
  const parts: string[] = [];

  parts.push('<memories>');

  const memorySection = formatMemoryXml(agentName, memoryContent, MEMORY_LIMIT);
  parts.push(memorySection);

  const userSection = formatUserProfileXml(agentName, userContent, USER_LIMIT);
  parts.push(userSection);

  if (workspaceContent !== undefined) {
    const workspaceSection = formatWorkspaceMemoryXml(workspaceContent, WORKSPACE_MEMORY_LIMIT);
    parts.push(workspaceSection);
  }

  parts.push('</memories>');

  return parts.join('\n');
}
