import { readMemorySettings, saveMemorySettings } from '@/lib/memory/settings';

export function GET() {
  return Response.json({ settings: readMemorySettings() });
}

export async function PUT(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body.dreamingPrompt !== 'string' || typeof body.summaryPrompt !== 'string'
    || (body.model !== null && (
      typeof body.model?.providerId !== 'string' || !body.model.providerId.trim()
      || typeof body.model?.modelId !== 'string' || !body.model.modelId.trim()
    ))) {
    return Response.json({ error: 'invalid_memory_settings' }, { status: 400 });
  }
  saveMemorySettings({
    model: body.model === null ? null : {
      providerId: body.model.providerId,
      modelId: body.model.modelId,
    },
    dreamingPrompt: body.dreamingPrompt,
    summaryPrompt: body.summaryPrompt,
  });
  return GET();
}
