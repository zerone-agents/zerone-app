import { NextRequest, NextResponse } from 'next/server';
import { replaceProviderPresets } from '@/lib/provider-catalog-sync';
import type { ErrorResponse, RemoteProviderPreset } from '@/types';
import { createDiagnosticLogger } from '@/lib/diagnostic-log';

const diagnosticLog = createDiagnosticLogger({ source: 'server' });

interface SyncRequestBody {
  presets?: RemoteProviderPreset[];
  reason?: string;
  preserveLockedApiKeyProviderKeys?: string[];
}

export async function POST(request: NextRequest) {
  let reason = 'unspecified';
  try {
    const body = await request.json() as SyncRequestBody;
    if (!Array.isArray(body.presets)) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Missing or invalid presets array' },
        { status: 400 },
      );
    }

    reason = typeof body.reason === 'string' ? body.reason : 'unspecified';
    const preserveLockedApiKeyProviderKeys = Array.isArray(body.preserveLockedApiKeyProviderKeys)
      ? body.preserveLockedApiKeyProviderKeys.filter(key => typeof key === 'string')
      : [];
    replaceProviderPresets(body.presets, { preserveLockedApiKeyProviderKeys });
    diagnosticLog.info('provider-catalog-sync-completed', {
      reason,
      providerCount: body.presets.length,
      keyedProviderCount: body.presets.filter(preset => Boolean(preset.lockedApiKey)).length,
      preservedKeyProviderCount: preserveLockedApiKeyProviderKeys.length,
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to sync provider catalog';
    diagnosticLog.error('provider-catalog-sync-failed', error, { reason });
    return NextResponse.json<ErrorResponse>(
      { error: message },
      { status: 500 },
    );
  }
}
