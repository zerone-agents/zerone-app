import { NextRequest, NextResponse } from 'next/server';
import { MemoryStore } from '@/lib/memory/store';
import { memoryProjectionContent, projectMemoryMarkdown, workspaceProjectionPath } from '@/lib/memory/projection';

const store = new MemoryStore();

/** Returns a read-only Markdown projection for file-preview consumers. */
export async function GET(request: NextRequest) {
  const workingDirectory = request.nextUrl.searchParams.get('workingDirectory');
  const requestedScope = request.nextUrl.searchParams.get('scope');
  const requestedLocale = request.nextUrl.searchParams.get('locale');
  const locale = requestedLocale === 'zh' ? 'zh' : 'en';
  const scope = requestedScope ?? (workingDirectory ? 'workspace' : 'global');
  if (!['global', 'user', 'workspace'].includes(scope)) return NextResponse.json({ error: 'invalid scope' }, { status: 400 });
  if (scope === 'workspace' && !workingDirectory) return NextResponse.json({ error: 'workingDirectory is required' }, { status: 400 });

  try {
    const workspaceId = scope === 'workspace' ? store.ensureWorkspace(workingDirectory!) : undefined;
    const content = memoryProjectionContent(scope as 'global' | 'user' | 'workspace', workspaceId, locale);
    if (!workspaceId) return NextResponse.json({ content });
    projectMemoryMarkdown();
    return NextResponse.json({ content, workspacePath: workspaceProjectionPath(workspaceId) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unable to project workspace memory' }, { status: 500 });
  }
}
