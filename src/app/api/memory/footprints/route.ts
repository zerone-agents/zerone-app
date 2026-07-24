import { NextResponse } from 'next/server';
import { MemoryStore } from '@/lib/memory/store';

// Compatibility endpoint during client upgrades; the product UI uses /audit.
export async function GET() {
  return NextResponse.json({ events: new MemoryStore().listAudit() });
}
