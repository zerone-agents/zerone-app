import { weightedMemoryLength } from './length';

export const MEMORY_LIMIT = 22000;
export const USER_LIMIT = 1375;
export const WORKSPACE_MEMORY_LIMIT = 10000;
export const MEMORY_AUDIT_EVENT_LIMIT = 200;

function formatGlobalMemoryXml(
  content: string,
  limit: number,
): string {
  const used = weightedMemoryLength(content);
  const percentage = Math.min(100, Math.round((used / limit) * 100));

  return [
    `<global_memory usage="${percentage}%" chars="${used}/${limit}">`,
    content || '(empty)',
    '</global_memory>',
  ].join('\n');
}

function formatUserProfileXml(
  content: string,
  limit: number,
): string {
  const used = weightedMemoryLength(content);
  const percentage = Math.min(100, Math.round((used / limit) * 100));

  return [
    `<user_profile usage="${percentage}%" chars="${used}/${limit}">`,
    content || '(empty)',
    '</user_profile>',
  ].join('\n');
}

function formatWorkspaceMemoryXml(
  content: string,
  limit: number,
): string {
  const used = weightedMemoryLength(content);
  const percentage = Math.min(100, Math.round((used / limit) * 100));

  return [
    `<workspace_memory usage="${percentage}%" chars="${used}/${limit}">`,
    content || '(empty)',
    '</workspace_memory>',
  ].join('\n');
}

export function renderSnapshot(
  _agentName: string,
  memoryContent: string,
  userContent: string,
  workspaceContent?: string,
): string {
  const parts: string[] = [];

  parts.push('<memories>');

  const memorySection = formatGlobalMemoryXml(memoryContent, MEMORY_LIMIT);
  parts.push(memorySection);

  const userSection = formatUserProfileXml(userContent, USER_LIMIT);
  parts.push(userSection);

  if (workspaceContent !== undefined) {
    const workspaceSection = formatWorkspaceMemoryXml(workspaceContent, WORKSPACE_MEMORY_LIMIT);
    parts.push(workspaceSection);
  }

  parts.push('</memories>');

  return parts.join('\n');
}
