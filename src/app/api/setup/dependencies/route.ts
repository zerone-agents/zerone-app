import { NextResponse } from 'next/server';
import { dependencyManager } from '@/lib/dependency-manager';

export async function GET() {
  try {
    const statuses = await dependencyManager.checkAll();
    const hasMissing = dependencyManager.hasMissing(statuses);
    return NextResponse.json({ statuses, hasMissing });
  } catch (error) {
    return NextResponse.json(
      { error: 'Failed to check dependencies', statuses: [], hasMissing: true },
      { status: 500 }
    );
  }
}