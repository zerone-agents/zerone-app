import { NextResponse } from 'next/server';
import { getCachedScenes } from '@/lib/scenes-catalog-sync';
import type { ErrorResponse } from '@/types';

export async function GET() {
  try {
    const scenes = getCachedScenes();
    return NextResponse.json({ scenes });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to get scenes' },
      { status: 500 },
    );
  }
}
