import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getMemoryService } from '@/lib/memory/service';

/** Lists known workspace identities for the structured memory editor. */
export async function GET() {
  const service = await getMemoryService();
  const sessionPaths = getDb().prepare(`SELECT DISTINCT working_directory FROM chat_sessions
    WHERE working_directory != ''`).all() as Array<{ working_directory: string }>;
  await Promise.all(sessionPaths.map(({ working_directory }) =>
    service.bind({ actor: 'host', workspace: working_directory }).catch(() => undefined)));
  return NextResponse.json({ workspaces: await service.admin.queryWorkspaces() });
}
