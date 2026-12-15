import type { RightWorkspaceController } from '@/hooks/useRightWorkspace';
import { normalizeWorkspacePath } from './path';

const inFlight = new Set<string>();

/** Memory is meaningful only for a real project directory, not an auto-created workspace. */
export function canOpenWorkspaceMemory(workingDirectory: string | null | undefined): workingDirectory is string {
  return !!workingDirectory
    && !/[\\/]\.zerone[\\/]workspace[\\/][a-f0-9]{32}$/i.test(workingDirectory);
}

/** Open the projected memory file in a File Tab, reusing an existing normalized path. */
export async function openWorkspaceMemory(
  controller: RightWorkspaceController,
  sessionId: string | null | undefined,
  workingDirectory: string | null | undefined,
): Promise<boolean> {
  if (!sessionId || !canOpenWorkspaceMemory(workingDirectory)) return false;
  const requestKey = `${sessionId}\u0000${workingDirectory}`;
  if (inFlight.has(requestKey)) return false;
  inFlight.add(requestKey);
  try {
    const response = await fetch(`/api/memory/projection?workingDirectory=${encodeURIComponent(workingDirectory)}`);
    const data = await response.json() as { workspacePath?: unknown };
    if (!response.ok || typeof data.workspacePath !== 'string' || !data.workspacePath) return false;
    if (controller.sessionId !== sessionId) return false;
    const memoryPath = data.workspacePath;
    const normalizedMemoryPath = normalizeWorkspacePath(memoryPath);
    const existing = controller.state.tabs.find(tab => (
      tab.kind === 'file'
      && !!tab.state.currentPath
      && normalizeWorkspacePath(tab.state.currentPath) === normalizedMemoryPath
    ));
    if (existing) controller.activateTab(existing.id);
    else controller.createTab('file', { file: { currentPath: memoryPath } });
    controller.openWorkspace();
    return true;
  } catch {
    return false;
  } finally {
    inFlight.delete(requestKey);
  }
}