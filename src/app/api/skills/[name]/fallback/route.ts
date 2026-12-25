import { NextRequest, NextResponse } from 'next/server';
import {
  activateManagedSkillVersion,
  ManagedSkillFallbackError,
} from '@/lib/db';
import {
  previewManagedSkillFallbacks,
  verifyManagedFallbackVersion,
} from '@/lib/managed-skill-fallback';

type Context = { params: Promise<{ name: string }> };

export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const { name } = await params;
    const preview = await previewManagedSkillFallbacks(name);
    if (!preview) return NextResponse.json({ error: 'Managed skill not found' }, { status: 404 });
    return NextResponse.json(preview);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load fallback versions' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { name } = await params;
    const preview = await previewManagedSkillFallbacks(name);
    if (!preview) return NextResponse.json({ error: 'Managed skill not found' }, { status: 404 });
    let body: { versionId?: unknown; expectedRevision?: unknown; pin?: unknown } = {};
    const text = await request.text();
    if (text.trim()) {
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
      }
    }
    if (body.versionId !== undefined && (typeof body.versionId !== 'string' || !body.versionId)) {
      return NextResponse.json({ error: 'versionId must be a non-empty string' }, { status: 400 });
    }
    if (body.expectedRevision !== undefined
      && (typeof body.expectedRevision !== 'number' || !Number.isInteger(body.expectedRevision)
        || body.expectedRevision < 0)) {
      return NextResponse.json({ error: 'expectedRevision must be a non-negative integer' }, { status: 400 });
    }
    if (body.pin !== undefined && typeof body.pin !== 'boolean') {
      return NextResponse.json({ error: 'pin must be a boolean' }, { status: 400 });
    }
    if (body.expectedRevision !== undefined && body.expectedRevision !== preview.revision) {
      return NextResponse.json({ error: 'Skill revision changed; refresh and retry', code: 'CONFLICT' }, { status: 409 });
    }
    const candidates = preview.fallbacks.filter(entry => entry.versionId !== preview.activeVersionId);
    const versionId = typeof body.versionId === 'string'
      ? body.versionId
      : candidates[0]?.versionId;
    if (!versionId) {
      return NextResponse.json({
        error: preview.activeIssue === 'uninstalled'
          ? 'Skill is uninstalled; restore or reinstall it first'
          : 'No verified installed fallback version is available',
        code: 'NO_FALLBACK',
      }, { status: 409 });
    }
    if (!candidates.some(entry => entry.versionId === versionId)) {
      return NextResponse.json({ error: 'Fallback version is not verified or not installed', code: 'INVALID_VERSION' }, { status: 409 });
    }
    const verified = await verifyManagedFallbackVersion(name, versionId);
    if (!verified) {
      return NextResponse.json({ error: 'Fallback version failed verification', code: 'INVALID_VERSION' }, { status: 409 });
    }
    const outcome = activateManagedSkillVersion(name, versionId, {
      expectedRevision: (body.expectedRevision as number | undefined) ?? preview.revision,
      pin: body.pin !== false,
    });
    return NextResponse.json({
      success: true,
      skillName: name,
      versionId,
      version: outcome.version.version,
      revision: outcome.revision,
      fallbacks: (await previewManagedSkillFallbacks(name))?.fallbacks ?? [],
    });
  } catch (error) {
    if (error instanceof ManagedSkillFallbackError) {
      const status = error.code === 'NOT_FOUND' ? 404 : 409;
      return NextResponse.json({ error: error.message, code: error.code }, { status });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to activate fallback version' },
      { status: 500 },
    );
  }
}
