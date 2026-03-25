import { NextRequest, NextResponse } from 'next/server';
import { getDraft, saveDraft, deleteDraft } from '@/lib/db';

export async function GET(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get('sessionId');
  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
  }
  const draft = getDraft(sessionId);
  return NextResponse.json({ draft: draft?.draft_text ?? '' });
}

export async function PUT(request: NextRequest) {
  const { sessionId, draftText } = await request.json();
  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
  }
  saveDraft(sessionId, draftText ?? '');
  return NextResponse.json({ success: true });
}

export async function DELETE(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get('sessionId');
  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
  }
  deleteDraft(sessionId);
  return NextResponse.json({ success: true });
}