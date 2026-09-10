import { NextRequest, NextResponse } from 'next/server';
import {
  MemoryConflictError,
  MemoryNotFoundError,
  defaultMemoryWorkspaceResolver,
  type MemoryScope,
  type MemoryStatus,
} from '@zerone-agent/agent-sdk';
import { isMemoryImportance } from '@/lib/memory/importance';
import { getMemoryService } from '@/lib/memory/service';

async function workspaceIdFor(request: NextRequest, scope: MemoryScope): Promise<string | undefined> {
  if (scope !== 'workspace') return undefined;
  const workDir = request.nextUrl.searchParams.get('workingDirectory');
  if (!workDir) throw new Error('workingDirectory is required for workspace memory.');
  const workspace = await defaultMemoryWorkspaceResolver(workDir);
  await (await getMemoryService()).bind({ actor: 'host', workspace: workDir });
  return workspace.id;
}

export async function GET(request: NextRequest) {
  try {
    const scope = (request.nextUrl.searchParams.get('scope') ?? 'global') as MemoryScope;
    if (!['global', 'user', 'workspace'].includes(scope)) return NextResponse.json({ error: 'invalid scope' }, { status: 400 });
    const status = (request.nextUrl.searchParams.get('status') ?? 'active') as MemoryStatus | 'all';
    if (!['active', 'archived', 'deleted', 'all'].includes(status)) return NextResponse.json({ error: 'invalid status' }, { status: 400 });
    const service = await getMemoryService();
    const workspaceId = await workspaceIdFor(request, scope);
    const records = status === 'all'
      ? (await Promise.all((['active', 'archived', 'deleted'] as MemoryStatus[]).map((item) =>
        service.admin.queryRecords({ scope, workspaceId, status: item })))).flat()
      : await service.admin.queryRecords({ scope, workspaceId, status });
    return NextResponse.json({ records });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 400 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { scope?: MemoryScope; workingDirectory?: string; content?: string; importance?: number };
    if (!body.scope || !['global', 'user', 'workspace'].includes(body.scope) || typeof body.content !== 'string' || !isMemoryImportance(body.importance)) {
      return NextResponse.json({ error: 'scope and content are required' }, { status: 400 });
    }
    const workspaceId = body.scope === 'workspace' && body.workingDirectory
      ? (await defaultMemoryWorkspaceResolver(body.workingDirectory)).id
      : undefined;
    if (body.scope === 'workspace' && body.workingDirectory) await (await getMemoryService()).bind({ actor: 'host', workspace: body.workingDirectory });
    const result = await (await getMemoryService()).admin.mutate(
      { type: 'create', scope: body.scope, workspaceId, content: body.content, importance: body.importance },
      { actor: 'host', ...(body.workingDirectory ? { workspace: body.workingDirectory } : {}) },
    );
    return NextResponse.json({ record: result.record }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json() as { id?: string; expectedRevision?: number; content?: string; importance?: number; status?: 'active' | 'archived' };
    if (!body.id || typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision) || (body.importance !== undefined && !isMemoryImportance(body.importance)) || (body.status !== undefined && !['active', 'archived'].includes(body.status))) return NextResponse.json({ error: 'id and expectedRevision are required' }, { status: 400 });
    const service = await getMemoryService();
    const current = (await service.admin.queryRecords({})).find((record) => record.id === body.id);
    if (!current) return NextResponse.json({ error: 'record not found' }, { status: 404 });
    const type = body.status === 'archived' ? 'archive' : body.status === 'active' && current.status === 'archived' ? 'restore' : 'update';
    const command = type === 'update'
      ? { type, recordId: body.id, expectedRevision: body.expectedRevision, changes: { content: body.content, importance: body.importance } } as const
      : { type, recordId: body.id, expectedRevision: body.expectedRevision } as const;
    const result = await service.admin.mutate(command, { actor: 'host' });
    return NextResponse.json({ record: result.record });
  } catch (error) {
    if (error instanceof MemoryConflictError) return NextResponse.json({ error: error.message, current: error.record }, { status: 409 });
    if (error instanceof MemoryNotFoundError) return NextResponse.json({ error: error.message }, { status: 404 });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const body = await request.json() as { id?: string; expectedRevision?: number; purge?: boolean };
    if (!body.id || typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision)) return NextResponse.json({ error: 'id and expectedRevision are required' }, { status: 400 });
    const result = await (await getMemoryService()).admin.mutate(
      { type: body.purge ? 'purge' : 'delete', recordId: body.id, expectedRevision: body.expectedRevision },
      { actor: 'host' },
    );
    return body.purge ? NextResponse.json({ success: true }) : NextResponse.json({ record: result.record });
  } catch (error) {
    if (error instanceof MemoryConflictError) return NextResponse.json({ error: error.message, current: error.record }, { status: 409 });
    if (error instanceof MemoryNotFoundError) return NextResponse.json({ error: error.message }, { status: 404 });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 400 });
  }
}
