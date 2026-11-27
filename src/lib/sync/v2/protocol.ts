import { createHash } from 'node:crypto';
import { parseVersion } from './state';
import { canonicalize, parseStrictJSON } from './json';
export { canonicalize, parseStrictJSON } from './json';

// Pinned to agent-hub PR #233, decb8bdde6f0069267829d8b3ebf15d8b8801205.
export interface SyncSessionPayload {
  id:string;title:string;created_at:string;updated_at:string;model:string;model_selection_id:string;
  system_prompt:string;status:string;mode:string;provider_id:string;agent_id:string;permission_profile:string;
  hidden:boolean;extra_directories:string;is_user_bound:boolean;
}
export interface SyncMessagePayload {id:string;role:string;content:string;created_at:string;hidden:boolean;token_usage:string;feedback:string;ordinal:number}
export interface Envelope {
  protocolVersion:2;projectionVersion:1;sourceId:string;appSessionId:string;version:string;snapshotId:string;
  kind:'replace'|'delete';payload:{session:SyncSessionPayload;messages:SyncMessagePayload[]}|null;digest:string;
}
export interface TargetKey {serverIdentity:string;origin:string;tenantId:string;userId:string}
export const MAX_REQUEST_BYTES=8388608;
export const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const digestPattern=/^[0-9a-f]{64}$/;
function object(v:unknown,keys:string[]):Record<string,unknown>{
  if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('Object required');
  const r=v as Record<string,unknown>;
  if(Object.keys(r).some(k=>!keys.includes(k)))throw new Error('Unknown field');return r;
}
function string(v:unknown):asserts v is string {if(typeof v!=='string')throw new Error('String required');}
function time(v:unknown):void {
  string(v);
  const m=v.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}| [+-]\d{4} [A-Z]{3,5})?$/);
  if(!m)throw new Error('Invalid timestamp');
  const [,year,month,day,hour,minute,second]=m.map(Number);
  const days=[31,year%4===0&&(year%100!==0||year%400===0)?29:28,31,30,31,30,31,31,30,31,30,31];
  if(month<1||month>12||day<1||day>days[month-1]||hour>23||minute>59||second>59)throw new Error('Invalid timestamp');
}
export function digestEnvelope(e:Omit<Envelope,'digest'>|Envelope):string {
  const payload={protocolVersion:e.protocolVersion,projectionVersion:e.projectionVersion,sourceId:e.sourceId,appSessionId:e.appSessionId,version:e.version,snapshotId:e.snapshotId,kind:e.kind,payload:e.payload};
  return createHash('sha256').update(canonicalize(payload)).digest('hex');
}
export function parseEnvelope(raw:string|Uint8Array):Envelope {
  const e=object(parseStrictJSON(raw),['protocolVersion','projectionVersion','sourceId','appSessionId','version','snapshotId','kind','payload','digest']);
  if(e.protocolVersion!==2||e.projectionVersion!==1)throw new Error('Unsupported protocol/projection');
  string(e.sourceId);string(e.snapshotId);string(e.appSessionId);string(e.digest);
  if(!uuidPattern.test(e.sourceId)||!uuidPattern.test(e.snapshotId)||!digestPattern.test(e.digest)||!e.appSessionId||Buffer.byteLength(e.appSessionId)>255)throw new Error('Invalid envelope identity');
  parseVersion(e.version);
  if(e.kind==='delete'){if(e.payload!==null)throw new Error('Delete payload must be null');}
  else if(e.kind==='replace'){
    const p=object(e.payload,['session','messages']);
    const fields=['id','title','created_at','updated_at','model','model_selection_id','system_prompt','status','mode','provider_id','agent_id','permission_profile','hidden','extra_directories','is_user_bound'];
    const s=object(p.session,fields);
    for(const field of fields)if(field==='hidden'||field==='is_user_bound'){if(typeof s[field]!=='boolean')throw new Error('Boolean required');}else string(s[field]);
    if(s.id!==e.appSessionId)throw new Error('Session identity mismatch');time(s.created_at);time(s.updated_at);
    if(!Array.isArray(p.messages))throw new Error('Messages array required');
    p.messages.forEach((v,i)=>{
      const m=object(v,['id','role','content','created_at','hidden','token_usage','feedback','ordinal']);
      for(const field of ['id','role','content','created_at','token_usage','feedback'])string(m[field]);
      if(!m.id||typeof m.hidden!=='boolean'||m.ordinal!==i)throw new Error('Invalid message identity or ordinal');time(m.created_at);
    });
  }else throw new Error('Invalid snapshot kind');
  const envelope=e as unknown as Envelope;
  if(digestEnvelope(envelope)!==e.digest)throw new Error('Digest mismatch');
  return envelope;
}
