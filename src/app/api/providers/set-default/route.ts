import { NextRequest, NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';

export async function POST(request: NextRequest) {
  try {
    const { provider_id } = await request.json();

    if (!provider_id || typeof provider_id !== 'string') {
      return NextResponse.json({ error: 'provider_id is required' }, { status: 400 });
    }

    svc.setDefaultProvider(provider_id);
    return NextResponse.json({ success: true, provider_id });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to set default provider';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}