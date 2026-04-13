import { NextRequest, NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';
import type { UpdateProviderRequest, ErrorResponse, ProviderResponse } from '@/types';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;

  try {
    const provider = svc.getProvider(id);
    if (!provider) {
      return NextResponse.json<ErrorResponse>({ error: 'Provider not found' }, { status: 404 });
    }
    return NextResponse.json<ProviderResponse>({ provider: svc.maskProviderForClient(provider) });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to get provider' },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;

  try {
    const body: UpdateProviderRequest = await request.json();

    if (body.api_key && body.api_key.startsWith('***')) {
      delete body.api_key;
    }

    const updated = svc.updateProvider(id, body);
    if (!updated) {
      return NextResponse.json<ErrorResponse>({ error: 'Provider not found' }, { status: 404 });
    }

    return NextResponse.json<ProviderResponse>({ provider: svc.maskProviderForClient(updated) });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to update provider' },
      { status: 500 }
    );
  }
}

export async function DELETE(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;

  try {
    const ok = svc.deleteProvider(id);
    if (!ok) {
      return NextResponse.json<ErrorResponse>({ error: 'Provider not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to delete provider' },
      { status: 500 }
    );
  }
}