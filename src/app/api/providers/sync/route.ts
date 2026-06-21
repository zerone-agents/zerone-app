import { NextRequest, NextResponse } from 'next/server';
import { replaceProviderPresets } from '@/lib/provider-catalog-sync';
import type { ErrorResponse, RemoteProviderPreset } from '@/types';

interface SyncRequestBody {
  presets?: RemoteProviderPreset[];
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as SyncRequestBody;
    if (!Array.isArray(body.presets)) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Missing or invalid presets array' },
        { status: 400 },
      );
    }

    replaceProviderPresets(body.presets);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to sync provider catalog';
    return NextResponse.json<ErrorResponse>(
      { error: message },
      { status: 500 },
    );
  }
}
