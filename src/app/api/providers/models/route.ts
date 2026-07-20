import { NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';
import type { ErrorResponse } from '@/types';

export async function GET() {
  try {
    const groups = svc.getAllModelGroups();
    return NextResponse.json({ groups });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to get models' },
      { status: 500 }
    );
  }
}