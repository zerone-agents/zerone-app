import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { SessionSearchResult } from '../db/search';
import { readAppHistory, HistoryReloadRequired } from './app-history';
import { searchableText } from './app-search';
import { assertSessionStoreReady } from './cutover';

export async function searchAppSessions(db: Database.Database, rawQuery: string, options: {limit?:number;cursor?:string;workingDirectory?:string} = {}) {
  assertSessionStoreReady(db);
  const query=rawQuery.trim().toLocaleLowerCase();
  const sessions=db.prepare(`SELECT id,title,working_directory,project_name,updated_at FROM chat_sessions
    WHERE status='active' AND hidden=0 ${options.workingDirectory?'AND working_directory=?':''}
    ORDER BY updated_at DESC,id ASC`).all(...(options.workingDirectory?[options.workingDirectory]:[])) as Array<{id:string;title:string;working_directory:string;project_name:string;updated_at:string}>;
  const matches: SessionSearchResult[]=[];
  for(const session of sessions) {
    const history=query?await readAppHistory(db,session.id,{limit:Number.MAX_SAFE_INTEGER}):null;
    const hits=(history?.messages??[]).flatMap(message=>{
      if(message.role!=='user' && message.role!=='assistant') return [];
      const text=searchableText(message.content);
      return text.toLocaleLowerCase().includes(query)?[{id:message.id,text}]:[];
    });
    const titleMatch=!!query && session.title.toLocaleLowerCase().includes(query);
    if(query && !titleMatch && hits.length===0) continue;
    const latest=hits.at(-1);
    matches.push({sessionId:session.id,title:session.title,workingDirectory:session.working_directory,
      projectName:session.project_name,updatedAt:session.updated_at,messageId:latest?.id??null,
      snippet:latest?.text??'',matchCount:hits.length,titleMatch});
  }
  const rank=(title:string)=>title.toLocaleLowerCase()===query?0:title.toLocaleLowerCase().startsWith(query)?1:2;
  matches.sort((a,b)=>Number(b.titleMatch)-Number(a.titleMatch)||rank(a.title)-rank(b.title)||b.matchCount-a.matchCount||b.updatedAt.localeCompare(a.updatedAt)||a.sessionId.localeCompare(b.sessionId));
  const stamp=createHash('sha256').update(JSON.stringify({query,workspace:options.workingDirectory??'',matches})).digest('hex');
  let offset=0;
  if(options.cursor) {
    try {
      const value=JSON.parse(Buffer.from(options.cursor,'base64url').toString());
      if(value.stamp!==stamp || !Number.isSafeInteger(value.offset) || value.offset<0 || value.offset>matches.length) throw new Error();
      offset=value.offset;
    } catch {throw new HistoryReloadRequired('Search changed; reload');}
  }
  const limit=Number.isFinite(options.limit)?Math.max(1,Math.min(query?50:10,Math.floor(options.limit!))):(query?20:10);
  const results=matches.slice(offset,offset+limit);
  const end=offset+results.length;
  return {results,nextCursor:end<matches.length?Buffer.from(JSON.stringify({stamp,offset:end})).toString('base64url'):null};
}
