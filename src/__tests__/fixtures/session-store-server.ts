/** Isolated acceptance host. Runs under Electron's Node ABI, never in the app. */
import { createServer, type Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { getDb, closeDb, createProvider, upsertProviderModel, setDefaultProviderId, setSetting } from '../../lib/db';
import { activateSessionStore } from '../../lib/session-store/activate';

const root = process.env.ZERONE_SESSIONSTORE_E2E_DIR;
if (!root || process.env.ZERONE_DATA_DIR !== root || process.env.HOME !== root) throw new Error('Isolated HOME and data directory required');
const directory: string = root;
const repo = process.cwd();
let child: ChildProcess | undefined;
let stopping = false;
let appPort = 0;
let wsPort = 0;
const requests: unknown[] = [];
// Ignore directories removed concurrently by workspace/checkpoint cleanup, but
// never follow symlinks outside this isolated fixture or hide access failures.
function sessionFiles(folder:string):string[] {
  let entries;
  try { entries=readdirSync(folder,{withFileTypes:true}); }
  catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
  return entries.flatMap(entry=>entry.isDirectory()?sessionFiles(join(folder,entry.name))
    :entry.isFile() && /^(transcript|todos)\.json$/.test(entry.name)?[join(folder,entry.name)]:[]);
}
async function listen(server: Server): Promise<number> {
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address=server.address(); if(!address || typeof address==='string') throw new Error('Missing port');
  return address.port;
}
async function stopApp(): Promise<void> {
  if(!child || child.exitCode!==null || child.signalCode!==null) return;
  const current=child;
  const exit=once(current,'exit');
  current.kill('SIGTERM');
  const timer=setTimeout(()=>current.kill('SIGKILL'),10000);
  try {await exit;} finally {clearTimeout(timer);}
}
async function startApp(): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    PATH:process.env.PATH, HOME:directory, USERPROFILE:directory, TMPDIR:process.env.TMPDIR,
    ELECTRON_RUN_AS_NODE:'1', NODE_ENV:'production', NEXT_TELEMETRY_DISABLED:'1',
    ZERONE_DATA_DIR:directory, HOSTNAME:'127.0.0.1', PORT:String(appPort), ZERONE_WS_PORT:String(wsPort),
  };
  child=spawn(process.execPath,[resolve(repo,'.next/standalone/server.js')],{cwd:resolve(repo,'.next/standalone'),env,stdio:['ignore','pipe','pipe']});
  for(const stream of [child.stdout,child.stderr]) stream?.on('data',data=>appendFileSync(join(directory,'server.log'),data));
  const deadline=Date.now()+60000;
  while(Date.now()<deadline) {
    if(child.exitCode!==null || child.signalCode!==null) throw new Error('Acceptance server exited; inspect server.log');
    try {const response=await fetch(`http://127.0.0.1:${appPort}/api/health`,{signal:AbortSignal.timeout(2000)});if(response.ok)return;} catch { /* Starting */ }
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('Acceptance server readiness timed out');
}
const llm=createServer(async(req,res)=>{
  try {
    if(req.url==='/control/restart' && req.method==='POST') {
      await stopApp();await startApp();res.end('{}');return;
    }
    if(req.url?.startsWith('/control/evidence')) {
      const db=new Database(join(directory,'zerone.db'),{readonly:true});
      try {res.setHeader('content-type','application/json');res.end(JSON.stringify({requests,
        legacyBodies:db.prepare('SELECT count(*) FROM messages').pluck().get(),
        records:db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(),
        sdkTaskMirrors:db.prepare("SELECT count(*) FROM tasks WHERE source='sdk'").pluck().get(),
        producers:db.prepare('SELECT count(*) FROM sdk_generation_producers WHERE ended=0 AND app_session_id=?').pluck().get(new URL(req.url,'http://localhost').searchParams.get('sessionId')),
        pending:db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE state IN ('prepared','committed') AND app_session_id=?").pluck().get(new URL(req.url,'http://localhost').searchParams.get('sessionId')),
        files:sessionFiles(directory),
      }));}finally{db.close();}return;
    }
    if(!req.url?.endsWith('/chat/completions')) {res.statusCode=404;res.end();return;}
    const chunks:Buffer[]=[];for await(const part of req)chunks.push(Buffer.from(part));
    const body=JSON.parse(Buffer.concat(chunks).toString()) as {stream?:boolean;messages?:Array<{role:string;content:unknown}>};
    requests.push(body);appendFileSync(join(directory,'model-requests.jsonl'),JSON.stringify(body)+'\n');
    const text='SessionStore acceptance answer';
    if(!body.stream){res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{role:'assistant',content:text},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}));return;}
    res.setHeader('content-type','text/event-stream');
    const last=body.messages?.filter(message=>!(typeof message.content==='string'&&message.content.startsWith('<system-reminder>'))).at(-1);
    if(last?.role==='user' && JSON.stringify(last.content).includes('Create acceptance todo')) {
      const tool={index:0,id:'acceptance-todo-call',type:'function',function:{name:'TodoWrite',arguments:JSON.stringify({todos:[{content:'SQLite todo acceptance',status:'pending',priority:'medium'}]})}};
      res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{role:'assistant',tool_calls:[tool]},finish_reason:null}]})}\n\n`);
      res.end(`data: ${JSON.stringify({choices:[{index:0,delta:{},finish_reason:'tool_calls'}]})}\n\ndata: [DONE]\n\n`);return;
    }
    if(last?.role==='user' && JSON.stringify(last.content).includes('Hold acceptance stream')) {
      res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content:'Partial acceptance response'},finish_reason:null}]})}\n\n`);
      await new Promise<void>(resolve=>{const timer=setTimeout(resolve,15000);res.once('close',()=>{clearTimeout(timer);resolve();});});
      if(res.destroyed)return;
    }
    for(const content of ['SessionStore ','acceptance ','answer']) {
      res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content},finish_reason:null}]})}\n\n`);
      await new Promise(resolve=>setTimeout(resolve,40));
    }
    res.end(`data: ${JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})}\n\ndata: [DONE]\n\n`);
  }catch(error){console.error(error);res.statusCode=500;res.setHeader('content-type','application/json');res.end(JSON.stringify({error:String(error)}));}
});
async function main() {
  const modelPort=await listen(llm);
  const reservation=createServer();appPort=await listen(reservation);await new Promise<void>(resolve=>reservation.close(()=>resolve()));
  const wsReservation=createServer();wsPort=await listen(wsReservation);await new Promise<void>(resolve=>wsReservation.close(()=>resolve()));
  const db=getDb();
  await activateSessionStore(db,{backupParent:join(directory,'backups'),legacyRoot:join(directory,'.agents','sessions'),assertExclusiveStartup:()=>{}});
  const provider=createProvider({name:'Acceptance fixture',protocol:'openai',base_url:`http://127.0.0.1:${modelPort}/v1`,api_key:'local-fixture-only'});
  upsertProviderModel({provider_id:provider.id,model_id:'acceptance-model',display_name:'Acceptance Model'});
  setDefaultProviderId(provider.id);setSetting('global_default_model','acceptance-model');setSetting('global_default_model_provider',provider.id);
  closeDb();
  await startApp();
  writeFileSync(join(directory,'ready.json'),JSON.stringify({baseURL:`http://127.0.0.1:${appPort}`,controlURL:`http://127.0.0.1:${modelPort}`,wsURL:`ws://127.0.0.1:${wsPort}`,providerId:provider.id}));
}
async function stop() {if(stopping)return;stopping=true;await stopApp();llm.close();process.exit();}
// This acceptance host owns its child process shutdown, not the app DB signal hook.
process.removeAllListeners('SIGTERM');process.removeAllListeners('SIGINT');
process.on('SIGTERM',()=>void stop());process.on('SIGINT',()=>void stop());
void main().catch(async error=>{console.error(error);await stopApp();llm.close();process.exitCode=1;});
