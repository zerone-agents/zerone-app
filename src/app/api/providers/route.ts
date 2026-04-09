import { NextRequest, NextResponse } from 'next/server';
import * as svc from '@/lib/provider-service';
import type { CreateProviderRequest, ErrorResponse, ProviderResponse } from '@/types';

function detectEnvVars(): Record<string, string> {
  const detected: Record<string, string> = {};
  const envKeys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'];
  for (const key of envKeys) {
    const val = process.env[key];
    if (val) {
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
    const providers = svc.getProviders().map(svc.maskProviderForClient);
    return NextResponse.json({ providers, env_detected: detectEnvVars() });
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

const provider = body.preset_key
      ? svc.createFromPreset(body.preset_key, body)
      : svc.createCustom(body);

    return NextResponse.json<ProviderResponse>(
      { provider: svc.maskProviderForClient(provider) },
      { status: 201 }
    );
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to create provider' },
      { status: 500 }
    );
  }
}