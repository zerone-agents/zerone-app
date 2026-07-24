import { NextResponse } from 'next/server';

// Kept only to provide a clear response to older clients. Structured record APIs
// live under /api/memory/records and are the sole mutation path.
export async function GET() {
  return NextResponse.json({ error: 'Memory Markdown API is deprecated. Use /api/memory/records.' }, { status: 410 });
}

export async function PUT() {
  return NextResponse.json({ error: 'Memory Markdown API is read-only. Use /api/memory/records.' }, { status: 410 });
}
