/** Retired: hidden legacy body writes bypassed SDK history and context. */
export async function POST() {
  return Response.json(
    { code: 'LEGACY_SYSTEM_NOTICE_RETIRED' },
    { status: 410, headers: { 'Cache-Control': 'no-store' } },
  );
}
