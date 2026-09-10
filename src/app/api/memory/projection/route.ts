import { NextRequest, NextResponse } from 'next/server';
import { defaultMemoryWorkspaceResolver } from '@zerone-agent/agent-sdk';
import { getMemoryService } from '@/lib/memory/service';
import { memoryProjectionContent, projectMemoryMarkdown, workspaceProjectionPath } from '@/lib/memory/projection';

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
    const workspaceId = scope === 'workspace' ? (await defaultMemoryWorkspaceResolver(workingDirectory!)).id : undefined;
    if (scope === 'workspace') await (await getMemoryService()).bind({ actor: 'host', workspace: workingDirectory! });
    const content = memoryProjectionContent(scope as 'global' | 'user' | 'workspace', workspaceId, locale);
    if (!workspaceId) return NextResponse.json({ content });
    projectMemoryMarkdown();
    return NextResponse.json({ content, workspacePath: workspaceProjectionPath(workspaceId) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unable to project workspace memory' }, { status: 500 });
  }
}
