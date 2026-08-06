import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { getSetting, setSetting, getDb } from '@/lib/db';
export async function GET() {
  try {
    // Check if setup was already completed
    const completedRaw = getSetting('setup_completed');
    const completed = completedRaw === 'true';

    // Provider status — check if any provider is configured in the database
    let provider: 'not-configured' | 'completed' | 'skipped' | 'needs-fix' = 'not-configured';
    const db = getDb();
    const row = db.prepare('SELECT COUNT(*) as cnt FROM api_providers').get() as { cnt: number } | undefined;
    if (row && row.cnt > 0) {
      provider = 'completed';
    } else {
      const providerSkipped = getSetting('setup_provider_skipped');
      provider = providerSkipped === 'true' ? 'skipped' : 'not-configured';
    }

    // Project status
    let project: 'not-configured' | 'completed' | 'skipped' | 'needs-fix' = 'not-configured';
    const projectSkipped = getSetting('setup_project_skipped');
    let defaultProject = getSetting('setup_default_project');
    if (!defaultProject) {
      const defaultWorkspace = path.join(os.homedir(), '.zerone', 'workspace');
      if (!fs.existsSync(/* turbopackIgnore: true */ defaultWorkspace)) {
        fs.mkdirSync(/* turbopackIgnore: true */ defaultWorkspace, { recursive: true });
      }
      setSetting('setup_default_project', defaultWorkspace);
      defaultProject = defaultWorkspace;
    }
    if (projectSkipped === 'true') {
      project = 'skipped';
    } else if (defaultProject) {
      try {
        const stat = fs.statSync(/* turbopackIgnore: true */ defaultProject);
        project = stat.isDirectory() ? 'completed' : 'needs-fix';
      } catch {
        project = 'needs-fix';
      }
    }

    return NextResponse.json({
      completed,
      provider,
      project,
      defaultProject: defaultProject || undefined,
    });
  } catch {
    return NextResponse.json({ error: 'Failed to get setup state' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    const { card, status, value } = body;

    if (!card || !status) {
      return NextResponse.json({ error: 'Missing card or status' }, { status: 400 });
    }

    switch (card) {
      case 'provider':
        if (status === 'skipped') setSetting('setup_provider_skipped', 'true');
        else if (status === 'completed') setSetting('setup_provider_skipped', '');
        break;
      case 'project':
        if (status === 'skipped') {
          setSetting('setup_project_skipped', 'true');
        } else if (status === 'completed' && value) {
          setSetting('setup_default_project', value);
          setSetting('setup_project_skipped', '');
        }
        break;
      case 'completed':
        setSetting('setup_completed', 'true');
        break;
      default:
        return NextResponse.json({ error: 'Unknown card' }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: 'Failed to update setup state' }, { status: 500 });
  }
}
