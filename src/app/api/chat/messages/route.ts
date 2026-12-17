import { NextRequest, NextResponse } from 'next/server';
import { getDb, getSession } from '@/lib/db';
import { appendAppMessage, reviseAppMessage, MessageVersionConflict } from '@/lib/session-store/app-operations';
import { writeAnnotation, type MessageAnnotation } from '@/lib/session-store/annotations';
import type { MessageIdentity } from '@/lib/session-store/types';
import { assertSessionStoreReady } from '@/lib/session-store/cutover';
import { recordSessionError } from '@/lib/session-store/events';
import { withSessionWrite } from '@/lib/session-store/origins';

export const runtime = 'nodejs';

function sourceIdentity(value: unknown): value is MessageIdentity {
  return !!value && typeof value === 'object' && ['sessionId','branchId','messageId','recordId'].every(key => typeof (value as Record<string,unknown>)[key] === 'string' && (value as Record<string,unknown>)[key] !== '');
}

function failure(error: unknown) {
  return NextResponse.json({ error:error instanceof Error?error.message:String(error) }, { status:error instanceof MessageVersionConflict?409:500 });
}

/** Append without invoking the model; the SDK owns the sole committed body. */
export async function POST(request: NextRequest) {
  try {
    const {session_id,role,content,generation_id} = await request.json();
    if (typeof session_id!=='string' || !['user','assistant','error'].includes(role) || typeof content!=='string' || !content) return NextResponse.json({error:'session_id, role and content are required'},{status:400});
    if (!getSession(session_id)) return NextResponse.json({error:'Session not found'},{status:404});
    if (role==='error') {
      if (!((typeof generation_id==='string' && generation_id.length>0) || (typeof generation_id==='number' && Number.isSafeInteger(generation_id)))) return NextResponse.json({error:'Error events require generation_id'},{status:400});
      return NextResponse.json({message:recordSessionError(getDb(),session_id,generation_id,content)});
    }
    return NextResponse.json({message:await appendAppMessage(session_id,role,content)});
  } catch(error) { return failure(error); }
}

/** Revisions require an exact current SDK version, never textual matching. */
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    const {session_id,source,content} = body;
    if (Object.hasOwn(body,'prompt_hint') || Object.hasOwn(body,'raw_request_block') || typeof session_id!=='string' || !sourceIdentity(source) || typeof content!=='string' || !content) return NextResponse.json({error:'Exact source identity, session_id and content required'},{status:400});
    if (!getSession(session_id)) return NextResponse.json({error:'Session not found'},{status:404});
    const updated = await reviseAppMessage(session_id,source,content);
    return NextResponse.json({ok:true,source:updated,updated_message_id:updated.recordId});
  } catch(error) { return failure(error); }
}

/** Display-only properties; this endpoint cannot change any message body. */
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const {session_id,source,attributes,block_id} = body;
    const sources=body.sources??[source];
    if (Object.hasOwn(body,'content') || typeof session_id!=='string' || !Array.isArray(sources) || sources.length===0 || sources.length>500 || !sources.every(sourceIdentity) || !attributes || typeof attributes!=='object' || (block_id!==undefined && typeof block_id!=='string')) return NextResponse.json({error:'Exact source identities and annotations required'},{status:400});
    if (!getSession(session_id)) return NextResponse.json({error:'Session not found'},{status:404});
    const db=getDb();
    assertSessionStoreReady(db);
    try { withSessionWrite(db,()=>{for(const identity of sources) writeAnnotation(db,session_id,identity,attributes as MessageAnnotation,block_id);}); }
    catch(error) { return NextResponse.json({error:error instanceof Error?error.message:String(error)},{status:400}); }
    return NextResponse.json({ok:true});
  } catch(error) { return failure(error); }
}
