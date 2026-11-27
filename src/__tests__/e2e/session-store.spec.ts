import WebSocket from 'ws';
import sharp from 'sharp';
import type { StreamGenerationInventory, StreamSignal, StreamPersisted, StreamReconciledAck } from '../../lib/live-stream/protocol';
import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

let fixture: ChildProcess;
let directory: string;
let ready: {baseURL:string;controlURL:string;wsURL:string;providerId:string};
let output='';

test.beforeAll(async()=>{
  test.setTimeout(90000);
  directory=await mkdtemp(join(tmpdir(),'zerone-sessionstore-e2e-'));
  fixture=spawn(resolve('node_modules/.bin/electron'),[resolve('node_modules/tsx/dist/cli.mjs'),resolve('src/__tests__/fixtures/session-store-server.ts')],{
    env:{NODE_ENV:'test',PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,ELECTRON_RUN_AS_NODE:'1',HOME:directory,USERPROFILE:directory,ZERONE_DATA_DIR:directory,ZERONE_SESSIONSTORE_E2E_DIR:directory},
    stdio:['ignore','pipe','pipe'],
  });
  fixture.stdout?.on('data',value=>{output+=String(value);});fixture.stderr?.on('data',value=>{output+=String(value);});
  console.log(`SessionStore acceptance artifacts: ${directory}`);
  await expect.poll(async()=>{
    if(fixture.exitCode!==null || fixture.signalCode!==null) throw new Error(output);
    try{ready=JSON.parse(await readFile(join(directory,'ready.json'),'utf8'));return true;}catch{return false;}
  },{timeout:75000,message:'isolated production service readiness'}).toBe(true);
});

test.afterAll(async()=>{
  if(directory)await writeFile(join(directory,'fixture.log'),output);
  if(!fixture || fixture.exitCode!==null || fixture.signalCode!==null)return;
  const exit=once(fixture,'exit');fixture.kill('SIGTERM');
  const timer=setTimeout(()=>fixture.kill('SIGKILL'),15000);
  try{await exit;}finally{clearTimeout(timer);}
});

test('production chat serves its referenced JavaScript and stylesheets', async ({ request }) => {
  const response = await request.get(`${ready.baseURL}/chat`);
  expect(response.ok()).toBe(true);
  const html = await response.text();
  const assets = [...new Set([...html.matchAll(/(?:src|href)="([^" ]*\/_next\/static\/[^" ]+\.(?:js|css)(?:\?[^" ]*)?)"/g)].map(match => match[1].replaceAll('&amp;', '&')))];
  expect(assets.some(asset => /\.js(?:\?|$)/.test(asset))).toBe(true);
  expect(assets.some(asset => /\.css(?:\?|$)/.test(asset))).toBe(true);
  for (const asset of assets) {
    const loaded = await request.get(new URL(asset, ready.baseURL).href);
    expect(loaded.status(), `Missing production asset: ${asset}`).toBe(200);
    expect(loaded.headers()['content-type']).toMatch(/javascript|css/);
    expect((await loaded.body()).length).toBeGreaterThan(0);
  }
});

test('production stream commits one history and resumes it after server restart',async({request})=>{
  const created=await request.post(`${ready.baseURL}/api/chat/sessions`,{data:{title:'Storage acceptance',model:'acceptance-model',provider_id:ready.providerId}});
  expect(created.status(),await created.text()).toBe(201);
  const {session}=await created.json();
  const historyURL=`${ready.baseURL}/api/chat/sessions/${session.id}/messages`;
  const send=async(content:string)=>{
    const response=await request.post(`${ready.baseURL}/api/chat`,{data:{session_id:session.id,content,model:'acceptance-model',provider_id:ready.providerId,enableFileCheckpointing:false}});
    expect(response.status(),await response.text()).toBe(200);
  };
  type Wire = StreamGenerationInventory | StreamSignal | StreamPersisted | StreamReconciledAck | {type:'ping'};
  const frames:Wire[]=[];
  const control=new WebSocket(ready.wsURL),data=new WebSocket(ready.wsURL);
  const dataFrames:unknown[]=[];
  control.on('message',raw=>{
    const frame=JSON.parse(String(raw)) as Wire;frames.push(frame);
    if(frame.type==='ping')control.send(JSON.stringify({type:'pong'}));
    if(frame.type==='stream.signal')control.send(JSON.stringify({type:'stream.signal-ack',sessionId:frame.sessionId,generationId:frame.generationId,eventId:frame.eventId}));
  });
  data.on('message',raw=>{const frame=JSON.parse(String(raw));dataFrames.push(frame);if(frame.type==='ping')data.send(JSON.stringify({type:'pong'}));});
  try {
  await Promise.all([once(control,'open'),once(data,'open')]);
  control.send(JSON.stringify({type:'stream.control-subscribe',protocolVersion:2,sessionIds:[session.id]}));
  await send('First acceptance question');
  control.send(JSON.stringify({type:'stream.control-subscribe',protocolVersion:2,sessionIds:[session.id]}));
  let generationId:string|undefined;
  await expect.poll(()=>{
    const inventory=frames.filter(frame=>frame.type==='stream.generation-inventory').at(-1);
    generationId=inventory?.activeGeneration?.generationId??inventory?.unreconciledGenerations?.[0]?.generationId;
    return generationId;
  }).toBeTruthy();
  data.send(JSON.stringify({type:'stream.data-subscribe',protocolVersion:2,sessionId:session.id,generationId,subscriptionEpoch:'acceptance',mode:'foreground',sinceSeq:0}));
  await expect.poll(()=>JSON.stringify(dataFrames)).toContain('SessionStore');
  await expect.poll(async()=>{
    const response=await request.get(historyURL);
    if(!response.ok())return [];
    const body=await response.json();
    return body.messages.filter((message:{role:string})=>message.role==='assistant').map((message:{content:string})=>message.content);
  },{timeout:45000}).toEqual([expect.stringContaining('SessionStore acceptance answer')]);
  await expect.poll(async()=> (await (await request.get(`${ready.controlURL}/control/evidence?sessionId=${session.id}`)).json()).pending).toBe(0);
  await expect.poll(()=>frames.some(frame=>frame.type==='stream.persisted'&&frame.generationId===generationId)).toBe(true);
  const persisted=frames.find((frame):frame is StreamPersisted=>frame.type==='stream.persisted'&&frame.generationId===generationId)!;
  const committed=await request.get(`${historyURL}?generationId=${generationId}&commitToken=${persisted.commitToken}`);
  expect(committed.ok(),await committed.text()).toBe(true);
  expect(await committed.text()).toContain('SessionStore acceptance answer');
  control.send(JSON.stringify({type:'stream.reconciled',sessionId:session.id,generationId,commitToken:persisted.commitToken}));
  await expect.poll(()=>frames.some(frame=>frame.type==='stream.reconciled-ack')).toBe(true);
  control.close();data.close();
  const before=await (await request.get(historyURL)).json();
  expect(before.messages.find((message:{role:string})=>message.role==='user').content).toContain('First acceptance question');
  expect((await request.post(`${ready.controlURL}/control/restart`)).ok()).toBe(true);
  const after=await (await request.get(historyURL)).json();
  expect(after.messages).toEqual(before.messages);
  await send('Follow-up after process restart');
  await expect.poll(async()=>{
    const body=await (await request.get(historyURL)).json();
    return body.messages.filter((message:{role:string})=>message.role==='assistant').length;
  },{timeout:45000}).toBe(2);
  await expect.poll(async()=> (await (await request.get(`${ready.controlURL}/control/evidence?sessionId=${session.id}`)).json()).pending).toBe(0);
  const evidence=await (await request.get(`${ready.controlURL}/control/evidence?sessionId=${session.id}`)).json();
  expect(evidence.legacyBodies).toBe(0);
  expect(evidence.records).toBeGreaterThanOrEqual(4);
  expect(evidence.files).toEqual([]);
  const resumedRequest=evidence.requests.find((body:unknown)=>JSON.stringify(body).includes('Follow-up after process restart'));
  expect(resumedRequest).toBeDefined();
  expect(JSON.stringify(resumedRequest)).toContain('First acceptance question');
  expect(JSON.stringify(resumedRequest)).toContain('SessionStore acceptance answer');
  } finally {control.terminate();data.terminate();}
});

test('compacted history, point fork, revision, feedback and search share SDK records',async({request})=>{
  const created=await request.post(`${ready.baseURL}/api/chat/sessions`,{data:{title:'Branch acceptance',model:'acceptance-model',provider_id:ready.providerId}});
  expect(created.status(),await created.text()).toBe(201);
  const {session}=await created.json();
  const historyURL=`${ready.baseURL}/api/chat/sessions/${session.id}/messages`;
  for(let turn=0;turn<8;turn++) {
    for(const [role,content] of [['user',`branch question ${turn}`],['assistant',`saved answer ${turn}`]]) {
      const appended=await request.post(`${ready.baseURL}/api/chat/messages`,{data:{session_id:session.id,role,content}});
      expect(appended.ok(),await appended.text()).toBe(true);
    }
  }
  const compact=await request.post(`${ready.baseURL}/api/chat/compact`,{data:{sessionId:session.id}});
  expect(compact.ok(),await compact.text()).toBe(true);
  await expect.poll(async()=>{
    const body=await (await request.get(historyURL)).json();
    return body.messages.some((message:{content:string})=>message.content.includes('"compacted":true'));
  },{timeout:45000}).toBe(true);
  await expect.poll(async()=> (await (await request.get(`${ready.controlURL}/control/evidence?sessionId=${session.id}`)).json()).pending).toBe(0);
  const compressed=await (await request.get(historyURL)).json();
  for(let turn=0;turn<8;turn++) expect(compressed.messages.some((message:{content:string})=>message.content===`branch question ${turn}`)).toBe(true);
  const selected=compressed.messages.find((message:{content:string})=>message.content==='branch question 3');
  const fork=await request.post(`${ready.baseURL}/api/chat/fork`,{data:{sessionId:session.id,source:selected.sources[0]}});
  expect(fork.ok(),await fork.text()).toBe(true);
  const {newSessionId}=await fork.json();
  const targetURL=`${ready.baseURL}/api/chat/sessions/${newSessionId}/messages`;
  const target=await (await request.get(targetURL)).json();
  expect(target.messages.map((message:{content:string})=>message.content)).toEqual([
    'branch question 0','saved answer 0','branch question 1','saved answer 1','branch question 2','saved answer 2','branch question 3',
  ]);
  expect((await (await request.get(historyURL)).json()).messages).toEqual(compressed.messages);
  const assistant=compressed.messages.find((message:{content:string})=>message.content==='saved answer 2');
  const revised=await request.put(`${ready.baseURL}/api/chat/messages`,{data:{session_id:session.id,source:assistant.sources[0],content:'revised-image-result'}});
  expect(revised.ok(),await revised.text()).toBe(true);
  const {source}=await revised.json();
  const feedback=await request.patch(`${ready.baseURL}/api/chat/messages`,{data:{session_id:session.id,source,attributes:{feedback:'positive'}}});
  expect(feedback.ok(),await feedback.text()).toBe(true);
  const latest=await (await request.get(historyURL)).json();
  expect(latest.messages.find((message:{content:string})=>message.content==='revised-image-result').feedback).toBe('positive');
  expect(latest.messages.some((message:{content:string})=>message.content==='saved answer 2')).toBe(false);
  expect((await (await request.get(targetURL)).json()).messages).toEqual(target.messages);
  const found=await request.get(`${ready.baseURL}/api/search/sessions/${session.id}?q=revised-image-result`);
  expect(found.ok(),await found.text()).toBe(true);
  expect((await found.json()).results).toHaveLength(1);
  const stale=await request.put(`${ready.baseURL}/api/chat/messages`,{data:{session_id:session.id,source:assistant.sources[0],content:'stale overwrite'}});
  expect(stale.status()).toBe(409);
  const resumed=await request.post(`${ready.baseURL}/api/chat`,{data:{session_id:session.id,content:'Check revised context',provider_id:ready.providerId,model:'acceptance-model',enableFileCheckpointing:false}});
  expect(resumed.ok(),await resumed.text()).toBe(true);
  await expect.poll(async()=>{
    const body=await (await request.get(historyURL)).json();
    return body.messages.some((message:{content:string})=>message.content.includes('SessionStore acceptance answer')&&!message.content.includes('"type":"compact"'));
  },{timeout:45000}).toBe(true);
  const evidence=await (await request.get(`${ready.controlURL}/control/evidence?sessionId=${session.id}`)).json();
  const modelRequest=evidence.requests.find((body:unknown)=>JSON.stringify(body).includes('Check revised context'));
  expect(JSON.stringify(modelRequest)).toContain('revised-image-result');
  expect(JSON.stringify(modelRequest)).not.toContain('saved answer 2');
  expect(evidence.legacyBodies).toBe(0);
});

test('TodoWrite persists without a mirror and interrupted chat can resume',async({request})=>{
  const created=await request.post(`${ready.baseURL}/api/chat/sessions`,{data:{title:'Tool and stop acceptance',model:'acceptance-model',provider_id:ready.providerId}});
  expect(created.status()).toBe(201);
  const {session}=await created.json();
  const historyURL=`${ready.baseURL}/api/chat/sessions/${session.id}/messages`;
  const evidenceURL=`${ready.controlURL}/control/evidence?sessionId=${session.id}`;
  const send=async(content:string)=>{
    const response=await request.post(`${ready.baseURL}/api/chat`,{data:{session_id:session.id,content,model:'acceptance-model',provider_id:ready.providerId,enableFileCheckpointing:false}});
    expect(response.ok(),await response.text()).toBe(true);
  };
  await send('Create acceptance todo');
  const tasksURL=`${ready.baseURL}/api/tasks?session_id=${session.id}`;
  await expect.poll(async()=>{
    const response=await request.get(tasksURL);if(!response.ok())return [];
    return (await response.json()).tasks.map((task:{title:string})=>task.title);
  },{timeout:30000}).toEqual(['SQLite todo acceptance']);
  await expect.poll(async()=> (await (await request.get(evidenceURL)).json()).producers).toBe(0);
  expect((await (await request.get(evidenceURL)).json()).sdkTaskMirrors).toBe(0);
  await send('Hold acceptance stream');
  await expect.poll(async()=>{
    const evidence=await (await request.get(evidenceURL)).json();
    return evidence.requests.some((body:{messages?:Array<{content:unknown}>})=>JSON.stringify(body.messages).includes('Hold acceptance stream'));
  }).toBe(true);
  const stop=await request.post(`${ready.baseURL}/api/chat/interrupt`,{data:{sessionId:session.id}});
  expect(stop.ok()).toBe(true);expect((await stop.json()).interrupted).toBe(true);
  await expect.poll(async()=> (await (await request.get(evidenceURL)).json()).producers,{timeout:5000}).toBe(0);
  await expect.poll(async()=> (await (await request.get(evidenceURL)).json()).pending).toBe(0);
  await send('Resume after explicit stop');
  await expect.poll(async()=>{
    const history=await (await request.get(historyURL)).json();
    return history.messages.some((message:{role:string;content:string})=>message.role==='user'&&message.content.includes('Resume after explicit stop'));
  },{timeout:30000}).toBe(true);
  await expect.poll(async()=> (await (await request.get(evidenceURL)).json()).producers).toBe(0);
  await expect.poll(async()=> (await (await request.get(evidenceURL)).json()).pending).toBe(0);
  const resumedHistory=await (await request.get(historyURL)).json();
  const resumeIndex=resumedHistory.messages.findIndex((message:{role:string;content:string})=>message.role==='user'&&message.content.includes('Resume after explicit stop'));
  expect(resumedHistory.messages.slice(resumeIndex+1).some((message:{role:string;content:string})=>message.role==='assistant'&&message.content.includes('SessionStore acceptance answer'))).toBe(true);
  expect((await (await request.get(tasksURL)).json()).tasks.map((task:{title:string})=>task.title)).toEqual(['SQLite todo acceptance']);
  const evidence=await (await request.get(evidenceURL)).json();
  expect(evidence.legacyBodies).toBe(0);expect(evidence.files).toEqual([]);
});


test('uploaded image survives SDK persistence, restart and the next model request', async ({ request }) => {
  const created = await request.post(`${ready.baseURL}/api/chat/sessions`, {data:{title:'Image acceptance',model:'acceptance-model',provider_id:ready.providerId}});
  expect(created.status(), await created.text()).toBe(201);
  const {session} = await created.json();
  const png = await sharp({create:{width:80,height:60,channels:3,background:'#125a93'}}).png().toBuffer();
  const upload = await request.post(`${ready.baseURL}/api/chat/files`, {data:{sessionId:session.id,files:[{id:'acceptance-image',name:'acceptance.png',type:'image/png',data:png.toString('base64')}]}});
  expect(upload.ok(), await upload.text()).toBe(true);
  const {files} = await upload.json();
  expect(files).toHaveLength(1);
  expect(files[0].filePath).toContain('.zerone-uploads');
  const send = async (content:string, attachments?:unknown[]) => {
    const sent = await request.post(`${ready.baseURL}/api/chat`, {data:{session_id:session.id,content,files:attachments,model:'acceptance-model',provider_id:ready.providerId,enableFileCheckpointing:false}});
    expect(sent.ok(), await sent.text()).toBe(true);
  };
  const historyURL = `${ready.baseURL}/api/chat/sessions/${session.id}/messages`;
  await send('Inspect acceptance image', files);
  await expect.poll(async () => {
    const history = await (await request.get(historyURL)).json();
    return history.messages.filter((message:{role:string}) => message.role === 'assistant').length;
  }, {timeout:45000}).toBe(1);
  const original = await (await request.get(historyURL)).json();
  const user = original.messages.find((message:{role:string}) => message.role === 'user');
  const blocks = JSON.parse(user.content) as Array<{type:string;source?:{type:string;media_type:string;data:string};text?:string}>;
  const image = blocks.find(block => block.type === 'image');
  expect(image?.source?.type).toBe('base64');
  expect(image?.source?.data.length).toBeGreaterThan(0);
  const metadata = await sharp(Buffer.from(image!.source!.data,'base64')).metadata();
  expect(metadata.width).toBe(80);expect(metadata.height).toBe(60);
  expect(blocks.find(block => block.type === 'text')?.text).toContain('acceptance.png');
  await expect.poll(async()=> (await (await request.get(`${ready.controlURL}/control/evidence?sessionId=${session.id}`)).json()).pending).toBe(0);
  expect((await request.post(`${ready.controlURL}/control/restart`)).ok()).toBe(true);
  expect((await (await request.get(historyURL)).json()).messages).toEqual(original.messages);
  await send('Continue after image restart');
  await expect.poll(async () => {
    const history = await (await request.get(historyURL)).json();
    return history.messages.filter((message:{role:string}) => message.role === 'assistant').length;
  }, {timeout:45000}).toBe(2);
  const evidence = await (await request.get(`${ready.controlURL}/control/evidence?sessionId=${session.id}`)).json();
  const resumed = evidence.requests.find((body:unknown) => JSON.stringify(body).includes('Continue after image restart'));
  expect(resumed).toBeDefined();
  expect(JSON.stringify(resumed)).toContain('image_url');
  expect(JSON.stringify(resumed)).toContain(image!.source!.data);
  expect(evidence.legacyBodies).toBe(0);expect(evidence.files).toEqual([]);
});
