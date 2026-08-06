import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';

export async function POST(req: NextRequest) {
  const { path } = await req.json();
  if (!path || typeof path !== 'string') {
    return NextResponse.json({ error: 'Missing path' }, { status: 400 });
  }

  const platform = process.platform;
  let cmd: string;
  let args: string[];

  if (platform === 'darwin') {
    cmd = 'open';
    args = [path];
  } else if (platform === 'win32') {
    cmd = 'explorer';
    args = [path];
  } else {
    cmd = 'xdg-open';
    args = [path];
  }

  return new Promise<NextResponse>((resolve) => {
    execFile(/* turbopackIgnore: true */ cmd, args, (err) => {
      if (err) {
        resolve(NextResponse.json({ error: err.message }, { status: 500 }));
      } else {
        resolve(NextResponse.json({ ok: true }));
      }
    });
  });
}
