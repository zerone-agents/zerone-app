import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { listCommitFiles } from '@/lib/git-commit';
import type { ErrorResponse, GitCommitFilesResponse } from '@/types';

export async function GET(request: NextRequest) {
  const dir = request.nextUrl.searchParams.get('dir');
  const hash = request.nextUrl.searchParams.get('hash');
  if (!dir || !hash) {
    return NextResponse.json<ErrorResponse>({ error: 'Missing dir or hash parameter' }, { status: 400 });
  }

  try {
    const files = await listCommitFiles(path.resolve(dir), hash);
    return NextResponse.json<GitCommitFilesResponse>({ files });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message === 'Invalid commit' || message === 'Not a git repository' ? 400 : 500;
    return NextResponse.json<ErrorResponse>({ error: message }, { status });
  }
}
