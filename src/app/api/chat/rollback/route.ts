import { NextRequest, NextResponse } from 'next/server';
import { WriteNotAuthorizedError } from '@zerone-agent/agent-sdk/store';
import { getSession } from '@/lib/db';
import { rollbackAppMessage, MessageVersionConflict } from '@/lib/session-store/app-operations';
import type { MessageIdentity } from '@/lib/session-store/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isIdentity(value: unknown): value is MessageIdentity {
  return !!value && typeof value === 'object' && ['sessionId','branchId','messageId','recordId'].every(key => typeof (value as Record<string, unknown>)[key] === 'string' && (value as Record<string, unknown>)[key] !== '');
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (!body || typeof body.sessionId !== 'string' || !body.sessionId || !isIdentity(body.source) || Object.hasOwn(body,'rowid') || (body.dryRun !== undefined && typeof body.dryRun !== 'boolean')) {
      return NextResponse.json({success:false,error:'sessionId and exact source identity required'}, {status:400});
    }
    if (!getSession(body.sessionId)) return NextResponse.json({success:false,error:'Session not found'}, {status:404});
    const result = await rollbackAppMessage(body.sessionId, body.source, body.dryRun === true);
    return NextResponse.json({success:true,...result});
  } catch (error) {
    const status = error instanceof SyntaxError ? 400 : error instanceof MessageVersionConflict || error instanceof WriteNotAuthorizedError ? 409 : 500;
    return NextResponse.json({success:false,error:error instanceof Error ? error.message : String(error)}, {status});
  }
}
