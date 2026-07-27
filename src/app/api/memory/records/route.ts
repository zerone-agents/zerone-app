import { NextRequest, NextResponse } from 'next/server';
import { MemoryConflictError, MemoryStore, type MemoryScope, type MemoryStatus } from '@/lib/memory/store';
import { isMemoryImportance } from '@/lib/memory/importance';

const store = new MemoryStore();

function workspaceIdFor(request: NextRequest, scope: MemoryScope): string | undefined {
  if (scope !== 'workspace') return undefined;
  const workDir = request.nextUrl.searchParams.get('workingDirectory');
  if (!workDir) throw new Error('workingDirectory is required for workspace memory.');
  return store.ensureWorkspace(workDir);
}

export async function GET(request: NextRequest) {
  try {
    const scope = (request.nextUrl.searchParams.get('scope') ?? 'global') as MemoryScope;
    if (!['global', 'user', 'workspace'].includes(scope)) return NextResponse.json({ error: 'invalid scope' }, { status: 400 });
    const status = (request.nextUrl.searchParams.get('status') ?? 'active') as MemoryStatus | 'all';
    if (!['active', 'archived', 'deleted', 'all'].includes(status)) return NextResponse.json({ error: 'invalid status' }, { status: 400 });
    return NextResponse.json({ records: store.list(scope, workspaceIdFor(request, scope), status) });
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
    const workspaceId = body.scope === 'workspace'
      ? (body.workingDirectory ? store.ensureWorkspace(body.workingDirectory) : undefined)
      : undefined;
    const record = store.create({ scope: body.scope, workspaceId, content: body.content, importance: body.importance }, { actor: 'ui', workspaceId });
    return NextResponse.json({ record }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json() as { id?: string; expectedRevision?: number; content?: string; importance?: number; status?: 'active' | 'archived' };
    if (!body.id || typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision) || (body.importance !== undefined && !isMemoryImportance(body.importance)) || (body.status !== undefined && !['active', 'archived'].includes(body.status))) return NextResponse.json({ error: 'id and expectedRevision are required' }, { status: 400 });
    const current = store.get(body.id);
    if (!current) return NextResponse.json({ error: 'record not found' }, { status: 404 });
    const record = store.update(body.id, body.expectedRevision, { content: body.content, importance: body.importance, status: body.status }, { actor: 'ui', workspaceId: current.workspaceId ?? undefined });
    return NextResponse.json({ record });
  } catch (error) {
    if (error instanceof MemoryConflictError) return NextResponse.json({ error: error.message, current: error.current }, { status: 409 });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const body = await request.json() as { id?: string; expectedRevision?: number; purge?: boolean };
    if (!body.id || typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision)) return NextResponse.json({ error: 'id and expectedRevision are required' }, { status: 400 });
    const current = store.get(body.id);
    if (!current) return NextResponse.json({ error: 'record not found' }, { status: 404 });
    if (body.purge) {
      store.purge(body.id, body.expectedRevision, { actor: 'ui', workspaceId: current.workspaceId ?? undefined });
      return NextResponse.json({ success: true });
    }
    return NextResponse.json({ record: store.delete(body.id, body.expectedRevision, { actor: 'ui', workspaceId: current.workspaceId ?? undefined }) });
  } catch (error) {
    if (error instanceof MemoryConflictError) return NextResponse.json({ error: error.message, current: error.current }, { status: 409 });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 400 });
  }
}
