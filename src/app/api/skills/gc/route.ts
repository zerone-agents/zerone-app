import { NextRequest, NextResponse } from 'next/server';
import { collectManagedSkillGc, type ManagedSkillGcOptions } from '@/lib/managed-skill-gc';

export async function GET() {
  try {
    return NextResponse.json(await collectManagedSkillGc({ dryRun: true }));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to preview skill GC' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    let body: { dryRun?: unknown; stagingMaxAgeMs?: unknown } = {};
    const text = await request.text();
    if (text.trim()) {
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
      }
    }
    if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
      return NextResponse.json({ error: 'dryRun must be a boolean' }, { status: 400 });
    }
    const options: ManagedSkillGcOptions = { dryRun: body.dryRun === true };
    if (body.stagingMaxAgeMs !== undefined) {
      if (typeof body.stagingMaxAgeMs !== 'number' || !Number.isFinite(body.stagingMaxAgeMs) || body.stagingMaxAgeMs < 0) {
        return NextResponse.json({ error: 'stagingMaxAgeMs must be a non-negative number' }, { status: 400 });
      }
      options.stagingMaxAgeMs = body.stagingMaxAgeMs;
    }
    return NextResponse.json(await collectManagedSkillGc(options));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to run skill GC' },
      { status: 500 },
    );
  }
}
