import { NextRequest, NextResponse } from 'next/server';
import { getProvider, updateProvider, deleteProvider, getDefaultProviderId, setDefaultProviderId, getAllProviders, getSetting, setSetting } from '@/lib/db';
import type { ProviderResponse, ErrorResponse, UpdateProviderRequest, ApiProvider } from '@/types';

interface RouteContext {
  params: Promise<{ id: string }>;
}

function maskApiKey(provider: ApiProvider): ApiProvider {
  let maskedKey = provider.api_key;
  if (maskedKey && maskedKey.length > 8) {
    maskedKey = '***' + maskedKey.slice(-8);
  }
  return { ...provider, api_key: maskedKey };
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;

  try {
    const provider = getProvider(id);
    if (!provider) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Provider not found' },
        { status: 404 }
      );
    }

    return NextResponse.json<ProviderResponse>({ provider: maskApiKey(provider) });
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

    const existing = getProvider(id);
    if (!existing) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Provider not found' },
        { status: 404 }
      );
    }

    // If api_key starts with ***, the client sent back a masked value — don't update it
    if (body.api_key && body.api_key.startsWith('***')) {
      delete body.api_key;
    }

    // Lock API key and base_url for built-in providers
    if (existing.is_builtin) {
      delete body.api_key;
      delete body.base_url;
    }

    const updated = updateProvider(id, body);
    if (!updated) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Failed to update provider' },
        { status: 500 }
      );
    }

    return NextResponse.json<ProviderResponse>({ provider: maskApiKey(updated) });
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
    const existing = getProvider(id);
    if (!existing) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Provider not found' },
        { status: 404 }
      );
    }

    // If deleting a builtin provider, mark that user explicitly dismissed it
    if (existing.is_builtin) {
      setSetting('builtin_provider_dismissed', '1');
    }

    const deleted = deleteProvider(id);
    if (!deleted) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Provider not found' },
        { status: 404 }
      );
    }

    // If the deleted provider was the default, clear the stale reference
    // and auto-switch to the first remaining provider (if any).
    const currentDefault = getDefaultProviderId();
    if (currentDefault === id) {
      const remaining = getAllProviders();
      if (remaining.length > 0) {
        setDefaultProviderId(remaining[0].id);
      } else {
        setDefaultProviderId('');
      }
    }

    // Also clear global_default_model / global_default_model_provider
    // if they reference the deleted provider.
    const globalProvider = getSetting('global_default_model_provider');
    if (globalProvider === id) {
      setSetting('global_default_model', '');
      setSetting('global_default_model_provider', '');
    }

    // Clean up legacy settings so migrateDb() won't re-create a "Default" provider
    // when api_providers becomes empty.
    if (getAllProviders().length === 0) {
      setSetting('anthropic_auth_token', '');
      setSetting('anthropic_base_url', '');
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to delete provider' },
      { status: 500 }
    );
  }
}
