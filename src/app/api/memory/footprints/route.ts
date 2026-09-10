import { NextResponse } from 'next/server';
import { getMemoryService } from '@/lib/memory/service';

// Compatibility endpoint during client upgrades; the product UI uses /audit.
export async function GET() {
  return NextResponse.json({ events: await (await getMemoryService()).admin.queryAudit({ limit: 50 }) });
}
