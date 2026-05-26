export const MEMORY_LIMIT = 2200;
export const USER_LIMIT = 1375;
export const WORKING_MEMORY_LIMIT = 22000;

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

function formatWorkingMemoryXml(
  agentName: string,
  content: string,
  limit: number,
): string {
  const used = content.length;
  const percentage = Math.min(100, Math.round((used / limit) * 100));

  return [
    `<working_memory agent="${agentName}" usage="${percentage}%" chars="${used}/${limit}">`,
    content || '(empty)',
    '</working_memory>',
  ].join('\n');
}

export function renderSnapshot(
  agentName: string,
  memoryContent: string,
  userContent: string,
  workingContent?: string,
): string {
  const parts: string[] = [];

  parts.push('<memories>');

  const workingSection = formatWorkingMemoryXml(agentName, workingContent ?? '', WORKING_MEMORY_LIMIT);
  parts.push(workingSection);

  const memorySection = formatMemoryXml(agentName, memoryContent, MEMORY_LIMIT);
  parts.push(memorySection);

  const userSection = formatUserProfileXml(agentName, userContent, USER_LIMIT);
  parts.push(userSection);

  parts.push('</memories>');

  return parts.join('\n');
}
