import { NextRequest, NextResponse } from 'next/server';
import { replaceScenes } from '@/lib/scenes-catalog-sync';
import type { ErrorResponse, RemoteScene } from '@/types';

interface SyncRequestBody {
  scenes?: RemoteScene[];
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as SyncRequestBody;
    if (!Array.isArray(body.scenes)) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Missing or invalid scenes array' },
        { status: 400 },
      );
    }

    replaceScenes(body.scenes);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to sync scenes';
    return NextResponse.json<ErrorResponse>(
      { error: message },
      { status: 500 },
    );
  }
}
