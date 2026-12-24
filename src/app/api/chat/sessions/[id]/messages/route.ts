import { NextRequest } from 'next/server';
import { getDb, getSession } from '@/lib/db';
import { readAppHistory,readGenerationMessages,HistoryReloadRequired } from '@/lib/session-store/app-history';
import { appendAppMessage } from '@/lib/session-store/app-operations';
import { SessionImportRequiredError } from '@/lib/session-store/first-access';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';

export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}) {
  try {
    const {id}=await params;
    if(!getSession(id)) return Response.json({error:'Session not found'},{status:404});
    const query=request.nextUrl.searchParams;
    if(query.has('generationId')||query.has('commitToken')){
      const generation=query.get('generationId'),token=query.get('commitToken');
      if(!generation||!token||['limit','before','cursor','around'].some(key=>query.has(key))) return Response.json({error:'Generation reads require a token and cannot be paginated'},{status:400});
      const result=readGenerationMessages(getDb(),id,generation,token);
      return Response.json(result.body,{status:result.status,headers:{'Cache-Control':'no-store'}});
    }
    const limit=Math.min(Math.max(Number.parseInt(query.get('limit')??'',10)||MESSAGE_PAGE_SIZE,1),500);
    const result=await readAppHistory(getDb(),id,{includeRecoveredInputs:true,limit,cursor:query.get('cursor')??query.get('before')??undefined,around:query.get('around')??undefined});
    if(!result) return Response.json({error:'Message not found'},{status:404});
    return Response.json(result,{headers:{'Cache-Control':'no-store'}});
  } catch(error){
    if (error instanceof SessionImportRequiredError) return Response.json({code:'SESSION_IMPORT_REQUIRED',reason:error.reason},{status:409,headers:{'Cache-Control':'no-store'}});
    return Response.json({error:error instanceof Error?error.message:String(error)},{status:error instanceof HistoryReloadRequired?409:500});
  }
}

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}) {
  try {
    const {id}=await params;
    if(!getSession(id)) return Response.json({error:'Session not found'},{status:404});
    const {content,files}=await request.json();
    if(typeof content!=='string'||!content) return Response.json({error:'Content is required'},{status:400});
    const text=Array.isArray(files)&&files.length?`<!--files:${JSON.stringify(files)}-->${content}`:content;
    return Response.json({message:await appendAppMessage(id,'user',text)},{status:201});
  } catch(error){return Response.json({error:error instanceof Error?error.message:String(error)},{status:500});}
}
