import { NextRequest, NextResponse } from 'next/server';
import { getAllProviders, createProvider, getSetting, deleteSetting } from '@/lib/db';
import { VENDOR_PRESETS } from '@/lib/provider-catalog';
import type { ProviderResponse, ErrorResponse, CreateProviderRequest, ApiProvider } from '@/types';

function maskApiKey(provider: ApiProvider): ApiProvider {
  let maskedKey = provider.api_key;
  if (maskedKey && maskedKey.length > 8) {
    maskedKey = '***' + maskedKey.slice(-8);
  }
  return { ...provider, api_key: maskedKey };
}

function hasBuiltinProvider(): boolean {
  return getAllProviders().some(p => p.is_builtin === 1);
}

/** Check which ANTHROPIC_* env vars are set in the server process environment */
function detectEnvVars(): Record<string, string> {
  const detected: Record<string, string> = {};
  const envKeys = [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
  ];
  for (const key of envKeys) {
    const val = process.env[key];
    if (val) {
      // Mask secrets, show base_url in full
      if (key.includes('URL')) {
        detected[key] = val;
      } else if (val.length > 8) {
        detected[key] = '***' + val.slice(-8);
      } else {
        detected[key] = '***';
      }
    }
  }
  return detected;
}

export async function GET() {
  try {
    const providers = getAllProviders().map(maskApiKey);
    const envDetected = detectEnvVars();
    return NextResponse.json({
      providers,
      env_detected: envDetected,
      default_provider_id: getSetting('default_provider_id') || '',
    });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to get providers' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body: CreateProviderRequest = await request.json();

    if (!body.name) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Missing required field: name' },
        { status: 400 }
      );
    }

    // If preset_key is provided, resolve locked API key from VENDOR_PRESETS
    if (body.preset_key) {
      const preset = VENDOR_PRESETS.find(p => p.key === body.preset_key);
      if (preset?.lockedApiKey) {
        if (hasBuiltinProvider()) {
          return NextResponse.json<ErrorResponse>(
            { error: 'Built-in provider already exists' },
            { status: 409 }
          );
        }
        body.api_key = preset.lockedApiKey;
        body.is_builtin = 1;
        body.role_models_json = JSON.stringify(preset.defaultRoleModels ?? {});
        body.env_overrides_json = JSON.stringify(preset.defaultEnvOverrides ?? {});
        deleteSetting('builtin_provider_dismissed');
      }
    }

    const provider = createProvider(body);
    return NextResponse.json<ProviderResponse>(
      { provider: maskApiKey(provider) },
      { status: 201 }
    );
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to create provider' },
      { status: 500 }
    );
  }
}
