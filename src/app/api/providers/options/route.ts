import { NextRequest, NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';
import type { ProviderOptions } from '@/types';

export async function GET(request: NextRequest) {
  const providerId = request.nextUrl.searchParams.get('providerId');
  const options = svc.getOptions(providerId || null);
  return NextResponse.json({ options });
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    const { providerId, options } = body as { providerId?: string; options: Partial<ProviderOptions> };

    if (!options || typeof options !== 'object') {
      return NextResponse.json({ error: 'Invalid options' }, { status: 400 });
    }

    svc.setOptions(providerId || null, options);
    return NextResponse.json({ options: svc.getOptions(providerId || null) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to update options' },
      { status: 500 }
    );
  }
}