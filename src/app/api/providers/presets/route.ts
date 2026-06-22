import { NextResponse } from 'next/server';
import { getVendorPresets } from '@/lib/provider-catalog-sync';
import type { ErrorResponse } from '@/types';

export async function GET() {
  try {
    const presets = getVendorPresets();
    return NextResponse.json({ presets });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to get presets' },
      { status: 500 }
    );
  }
}
