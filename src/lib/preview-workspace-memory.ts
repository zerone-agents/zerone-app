import path from 'node:path';
import { defaultMemoryWorkspaceResolver } from '@zerone-agent/agent-sdk';
import { memoryProjectionContent, workspaceProjectionPath } from './memory/projection';
import type { StoredSession } from './session-preview-grants';

/** Project only the current session's workspace memory; never read a caller-selected file. */
export async function previewWorkspaceMemory(
  session: StoredSession | undefined,
  requestedPath: string,
  dependencies: {
    resolveWorkspace?: typeof defaultMemoryWorkspaceResolver;
    readContent?: (workspaceId: string) => string;
  } = {},
): Promise<Buffer | undefined> {
  if (!session?.working_directory || !path.isAbsolute(session.working_directory) || !path.isAbsolute(requestedPath)) return undefined;
  if (path.dirname(path.resolve(requestedPath)) !== path.resolve(path.dirname(workspaceProjectionPath('placeholder')))) return undefined;
  const resolveWorkspace = dependencies.resolveWorkspace ?? defaultMemoryWorkspaceResolver;
  let workspace: Awaited<ReturnType<typeof defaultMemoryWorkspaceResolver>>;
  try { workspace = await resolveWorkspace(session.working_directory); } catch { return undefined; }
  const expected = workspaceProjectionPath(workspace.id);
  if (path.resolve(requestedPath) !== path.resolve(expected)) return undefined;
  const content = (dependencies.readContent ?? (id => memoryProjectionContent('workspace', id)))(workspace.id);
  const current = await resolveWorkspace(session.working_directory);
  if (current.id !== workspace.id || current.canonicalPath !== workspace.canonicalPath) throw new Error('Workspace changed while preparing preview');
  return Buffer.from(content, 'utf8');
}
