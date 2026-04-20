import { NextResponse } from 'next/server';

// ── Cron change notification (best-effort) ──
// The actual scheduler polls the database every second, so this endpoint
// is a no-op that simply returns 200 to avoid 404s from agent tools.

export async function POST() {
  return NextResponse.json({ ok: true });
}
