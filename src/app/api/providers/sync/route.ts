import { NextResponse } from 'next/server';
import { syncProviderCatalog } from '@/lib/provider-catalog-sync';
import type { ErrorResponse, SuccessResponse } from '@/types';

export async function POST() {
  try {
    const ok = await syncProviderCatalog();

    if (!ok) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Failed to sync provider catalog' },
        { status: 502 }
      );
    }

    return NextResponse.json<SuccessResponse>({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to sync provider catalog';
    return NextResponse.json<ErrorResponse>(
      { error: message },
      { status: 500 }
    );
  }
}
