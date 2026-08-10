import { NextRequest, NextResponse } from 'next/server';
import {
  getUserAgentsMdPath,
  readUserAgentsMd,
  writeUserAgentsMd,
} from '@/lib/personalization';

export async function GET() {
  try {
    return NextResponse.json({
      content: readUserAgentsMd(),
      path: getUserAgentsMdPath(),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to read personalization' },
      { status: 500 },
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json() as { content?: unknown };
    if (typeof body.content !== 'string') {
      return NextResponse.json({ error: 'Content must be a string' }, { status: 400 });
    }

    writeUserAgentsMd(body.content);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to save personalization';
    const status = message.includes('32 KiB') ? 413 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
