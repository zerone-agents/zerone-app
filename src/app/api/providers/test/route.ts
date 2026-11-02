import { NextRequest, NextResponse } from 'next/server';
import { getPreset } from '@/lib/provider-catalog-sync';
import { getProvider } from '@/lib/provider-service';
import type { ErrorResponse } from '@/types';

export async function POST(request: NextRequest) {
  try {
    const body: { preset_key?: string; provider_id?: string; base_url?: string; api_key?: string; model?: string } = await request.json();

    if (!body.preset_key) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Missing required field: preset_key' },
        { status: 400 }
      );
    }

    const preset = getPreset(body.preset_key);

    if (!preset) {
      return NextResponse.json<ErrorResponse>(
        { error: `Unknown preset_key: ${body.preset_key}` },
        { status: 400 }
      );
    }

    const baseUrl = (body.base_url || preset.baseUrl).replace(/\/+$/, '');

    if (!baseUrl) {
      return NextResponse.json<ErrorResponse>(
        { error: 'No base_url provided and preset has no default' },
        { status: 400 }
      );
    }

    const savedProvider = body.provider_id ? getProvider(body.provider_id) : undefined;
    if (body.provider_id && (!savedProvider || savedProvider.preset_key !== body.preset_key)) {
      return NextResponse.json<ErrorResponse>({ error: 'Provider not found or preset mismatch' }, { status: 400 });
    }
    const apiKey = body.api_key ?? savedProvider?.api_key ?? preset.lockedApiKey ?? '';

    const model = body.model || preset.defaultModels[0]?.modelId;

    if (!model) {
      return NextResponse.json<ErrorResponse>(
        { error: 'No available models for this provider' },
        { status: 400 }
      );
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);

    try {
      let url: string;
      let headers: Record<string, string>;
      let requestBody: object;

      if (preset.protocol === 'anthropic') {
        url = `${baseUrl}/v1/messages`;
        headers = {
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01',
        };
        if (preset.authStyle === 'api_key') {
          headers['x-api-key'] = apiKey;
        } else {
          headers['authorization'] = `Bearer ${apiKey}`;
        }
        requestBody = { model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 };
      } else {
        url = `${baseUrl}/chat/completions`;
        headers = {
          'content-type': 'application/json',
          'authorization': `Bearer ${apiKey}`,
        };
        requestBody = { model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 };
      }

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (res.ok) {
        return NextResponse.json({ ok: true });
      }

      let detail = '';
      try {
        detail = await res.text();
      } catch {
        // ignore body read errors
      }

      return NextResponse.json({
        ok: false,
        error: `${res.status} ${res.statusText}: ${detail}`,
        statusCode: res.status,
      });
    } catch (err: unknown) {
      clearTimeout(timeout);

      if (err instanceof DOMException && err.name === 'AbortError') {
        return NextResponse.json({ ok: false, error: 'Connection timed out (15s)' });
      }

      const message = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ ok: false, error: message });
    }
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to test connection' },
      { status: 500 }
    );
  }
}
