import { NextRequest } from 'next/server';
import { getSession } from '@/lib/db';
import { persistFileToUploadsDir } from '@/lib/file-upload';
import { isPathInWorkspace } from '@/lib/permission-policy';
import fs from 'fs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const body: {
    sessionId: string;
    files: Array<{ id?: string; name: string; type: string; data: string; sourcePath?: string }>;
  } = await request.json();

  const { sessionId, files } = body;

  if (!sessionId || !files || files.length === 0) {
    return new Response(
      JSON.stringify({ error: 'sessionId and files are required' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const session = getSession(sessionId);
  if (!session) {
    return new Response(
      JSON.stringify({ error: 'Session not found' }),
      { status: 404, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const workDir = session.working_directory || session.workspace_directory;

  const persisted = files.map((f) => {
    if (
      f.sourcePath &&
      isPathInWorkspace(f.sourcePath, workDir) &&
      fs.existsSync(f.sourcePath)
    ) {
      const stat = fs.statSync(f.sourcePath);
      return {
        id: f.id || `file-${Date.now()}`,
        name: f.name,
        type: f.type,
        size: stat.size,
        filePath: f.sourcePath,
      };
    }
    return persistFileToUploadsDir(f, workDir);
  });

  return new Response(
    JSON.stringify({ files: persisted }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}
