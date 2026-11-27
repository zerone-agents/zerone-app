import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { readAppHistory, HistoryReloadRequired } from './app-history';

export function searchableText(content: string): string {
  try {
    const blocks: unknown = JSON.parse(content);
    if (Array.isArray(blocks)) return blocks.flatMap(block=>block?.type==='text' && typeof block.text==='string' ? [block.text] : []).join('\n');
  } catch { /* Plain text is already searchable. */ }
  return content;
}

/** Search the same visible projection used for history, without a body mirror. */
export async function searchAppMessages(db: Database.Database, appId: string, rawQuery: string, options: {limit?:number;cursor?:string} = {}) {
  const query=rawQuery.trim().toLocaleLowerCase();
  const history=await readAppHistory(db,appId,{limit:Number.MAX_SAFE_INTEGER});
  const matches=(history?.messages ?? []).flatMap(message=>{
    if (message.role!=='user' && message.role!=='assistant') return [];
    const content=searchableText(message.content);
    return query && content.toLocaleLowerCase().includes(query)
      ? [{messageId:message.id,content,role:message.role,createdAt:message.created_at}] : [];
  });
  // Includes projected identities/content so annotation and branch changes also
  // invalidate pages. This cursor is never an old messages.rowid offset.
  const stamp=createHash('sha256').update(JSON.stringify({appId,query,messages:history?.messages})).digest('hex');
  let offset=0;
  if(options.cursor) {
    try {
      const value=JSON.parse(Buffer.from(options.cursor,'base64url').toString());
      if(value.stamp!==stamp || !Number.isSafeInteger(value.offset) || value.offset<0 || value.offset>matches.length) throw new Error();
      offset=value.offset;
    } catch {throw new HistoryReloadRequired('Search changed; reload');}
  }
  const limit=Number.isFinite(options.limit)?Math.max(1,Math.min(100,Math.floor(options.limit!))):100;
  const results=matches.slice(offset,offset+limit);
  const end=offset+results.length;
  return {results,total:matches.length,nextCursor:end<matches.length?Buffer.from(JSON.stringify({stamp,offset:end})).toString('base64url'):null};
}
