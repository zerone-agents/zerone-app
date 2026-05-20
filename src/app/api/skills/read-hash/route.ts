import { NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';
import os from 'os';

export async function GET(request: NextRequest) {
  const name = request.nextUrl.searchParams.get('name');
  if (!name) {
    return Response.json({ error: 'name required' }, { status: 400 });
  }
  const hashFile = path.join(os.homedir(), '.yione', 'skills', name, '.hash');
  if (!fs.existsSync(hashFile)) {
    return Response.json({ hash: null });
  }
  const hash = fs.readFileSync(hashFile, 'utf-8').trim();
  return Response.json({ hash });
}
