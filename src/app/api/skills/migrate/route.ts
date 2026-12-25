import { NextRequest, NextResponse } from 'next/server';
import {
  applySkillMigration,
  previewSkillMigration,
  SkillMigrationConflictError,
} from '@/lib/skill-migration';

export async function GET() {
  try {
    return NextResponse.json(await previewSkillMigration());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to preview skill migration' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    let body: { expectedRevision?: unknown; confirmTargets?: unknown; dryRun?: unknown } = {};
    const text = await request.text();
    if (text.trim()) {
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
      }
    }
    if (body.expectedRevision !== undefined && typeof body.expectedRevision !== 'string') {
      return NextResponse.json({ error: 'expectedRevision must be a string' }, { status: 400 });
    }
    if (body.confirmTargets !== undefined && (!Array.isArray(body.confirmTargets)
      || !body.confirmTargets.every(item => typeof item === 'string'))) {
      return NextResponse.json({ error: 'confirmTargets must be an array of target ids' }, { status: 400 });
    }
    if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
      return NextResponse.json({ error: 'dryRun must be a boolean' }, { status: 400 });
    }
    const result = await applySkillMigration({
      expectedRevision: body.expectedRevision,
      confirmTargets: body.confirmTargets,
      dryRun: body.dryRun,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof SkillMigrationConflictError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to migrate skills' },
      { status: 500 },
    );
  }
}
