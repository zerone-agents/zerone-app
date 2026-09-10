import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';

// Component/transport CPU comparison against a real historical checkout. This
// intentionally does not claim full ChatView, native App Nap, or shell coverage.
const root = process.cwd();
const baseline = process.argv[2];
const paragraphRepeats = Number(process.argv[3] ?? 32);
const workload = process.argv[4] ?? 'text';
if (!['text', 'mixed'].includes(workload)) throw new Error('Workload must be text or mixed');
if (!Number.isSafeInteger(paragraphRepeats) || paragraphRepeats < 1) throw new Error('Paragraph repeat count must be positive');
if (!baseline || !path.isAbsolute(baseline)) throw new Error('Pass the absolute path of the isolated baseline checkout');
const artifacts = await mkdtemp(path.join(os.tmpdir(), 'zerone-stream-cpu-'));
const revision = directory => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' }).trim();
const versions = { legacy: revision(baseline), delta: revision(root) };
const nodePaths = [path.join(root, 'node_modules')];
const browser = await chromium.launch();
const results = [];
try {
  for (const mode of ['legacy', 'delta']) {
    const checkout = mode === 'legacy' ? baseline : root;
    const resolve = file => path.join(checkout, 'src', file);
    const tsconfigRaw = { compilerOptions: { baseUrl: checkout, paths: { '@/*': ['./src/*'] }, jsx: 'react-jsx' } };
    const registryFile = path.join(artifacts, `${mode}-registry.mjs`);
    await build({ entryPoints: [resolve('lib/stream-registry.ts')], bundle: true, platform: 'node', format: 'esm',
      packages: 'external', outfile: registryFile, nodePaths, tsconfigRaw });
    const { StreamRegistry } = await import(pathToFileURL(registryFile).href);
    const registry = new StreamRegistry();
    const controllers = new Map();
    const ids = ['cpu-a', 'cpu-b', 'cpu-c', 'cpu-d'];
    const streams = ids.map(id => registry.register(id, () => new ReadableStream({ start(controller) { controllers.set(id, controller); } }), { sdkSessionId: '' }));
    const drains = streams.map(async stream => { const reader = stream.collectorStream.getReader(); while (!(await reader.read()).done) { /* raw collector */ } });
    const adapter = mode === 'legacy' ? `
      import {subscribeChatWebSocket} from ${JSON.stringify(resolve('lib/runtime-websocket-client.ts'))};
      import {setSessionSnapshot,getSessionSnapshot} from ${JSON.stringify(resolve('lib/session-stream-store.ts'))};
      function connect(update, port) {
        window.electronAPI={env:{getWebSocketPort:async()=>port}};
        window.benchmarkSequences={};
        window.benchmarkToolOutputLength=()=>getSessionSnapshot(ids[3])?.streamingToolOutput.length;
        for(const id of ids) subscribeChatWebSocket(id,message=>{
          if(message.type==='snapshot') {window.benchmarkSequences[id]=message.seq;setSessionSnapshot(id,message.seq,message.snapshot); if(id===ids[0]) update(message.snapshot);}
        });
      }` : `
      import {LiveStreamSync} from ${JSON.stringify(resolve('lib/live-stream/sync-client.ts'))};
      function connect(update, port) {
        const socket=new WebSocket('ws://127.0.0.1:'+port);
        const sync=new LiveStreamSync({sendControl(){},sendData:message=>socket.send(JSON.stringify(message)),
          onView:(_,snapshot)=>update(snapshot),onSummary(){},onNotification(){},reconcile:async proof=>proof});
        sync.setSessions(ids);sync.setForeground(ids[0]);
        window.benchmarkSequences={};
        const generations={};
        window.benchmarkToolOutputLength=()=>sync.getDocument({sessionId:ids[3],generationId:generations[ids[3]]})?.view().streamingToolOutput.length;
        socket.onopen=()=>sync.dataOpened();
        socket.onmessage=event=>{const message=JSON.parse(event.data);if(message.type==='stream.generation-inventory'){generations[message.sessionId]=message.activeGeneration.generationId;sync.acceptControl(message);}else {sync.acceptData(message);window.benchmarkSequences[message.sessionId]=sync.getDocument(message)?.appliedSeq;}};
      }`;
    const source = `import {useEffect,useState} from 'react';import{createRoot}from'react-dom/client';
      import {MessageList} from ${JSON.stringify(resolve('components/chat/MessageList.tsx'))};
      import {I18nProvider} from ${JSON.stringify(resolve('components/layout/I18nProvider.tsx'))};
      const ids=${JSON.stringify(ids)};${adapter}
      function Fixture(){const[snapshot,setSnapshot]=useState(null);useEffect(()=>{connect(setSnapshot,window.benchmarkPort);},[]);
        return <I18nProvider><div style={{display:'flex',flexDirection:'column',height:600,width:840}}>
          <MessageList messages={[]} streamingBlocks={snapshot?.streamingBlocks??[]} streamSnapshot={snapshot} isStreaming={true} onRollback={()=>{}}/>
        </div></I18nProvider>;}
      createRoot(document.getElementById('root')).render(<Fixture/>);`;
    const bundle = await build({ stdin: { contents: source, loader: 'tsx', resolveDir: checkout }, bundle: true,
      platform: 'browser', format: 'iife', write: false, nodePaths, tsconfigRaw,
      define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' } });
    const styles = await postcss([tailwindcss()]).process(await readFile(resolve('app/globals.css'), 'utf8'), { from: resolve('app/globals.css') });
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise(resolve => wss.on('listening', resolve));
    let subscribed = 0, bytes = 0, maxFrameBytes = 0, maxBufferedBytes = 0;
    const connections = [], servers = [];
    // The legacy client has a 15 s heartbeat watchdog. Keep long profiling runs
    // alive rather than mistaking a fixture's missing heartbeat for dropped data.
    const heartbeat=setInterval(()=>{
      for(const socket of connections)if(socket.readyState===1){
        if(mode==='legacy')socket.send(JSON.stringify({type:'ping'}));else socket.ping();
      }
    },5000);
    heartbeat.unref();
    const serverFile = path.join(artifacts, 'delta-server.mjs');
    if (mode === 'delta') await build({ entryPoints: [resolve('lib/live-stream/sync-server.ts')], bundle: true,
      platform: 'node', format: 'esm', outfile: serverFile, nodePaths, tsconfigRaw });
    wss.on('connection', async socket => {
      connections.push(socket);
      const send = socket.send.bind(socket);
      socket.send = (data, ...args) => {
        const frameBytes=Buffer.byteLength(data);bytes+=frameBytes;maxFrameBytes=Math.max(maxFrameBytes,frameBytes);
        const result=send(data,...args);maxBufferedBytes=Math.max(maxBufferedBytes,socket.bufferedAmount);return result;
      };
      if (mode === 'delta') {
        const { StreamSyncServer } = await import(pathToFileURL(serverFile).href);
        const server = new StreamSyncServer(registry, socket, () => socket.terminate()); servers.push(server);
        socket.on('message', data => { if (server.handle(JSON.parse(data.toString()))) subscribed++; });
        ids.forEach((sessionId,index)=>socket.send(JSON.stringify({type:'stream.generation-inventory',sessionId,inventoryRevision:1,
          activeGeneration:{generationId:streams[index].generation.generationId,startedAt:1,state:'running',headSeq:null,persistedProof:null},unreconciledGenerations:[]})));
      } else socket.on('message', data => {
        const message=JSON.parse(data.toString());
        if(message.type==='subscribe'){
          subscribed++;
          // Production subscribe immediately restores the current snapshot,
          // including after the legacy watchdog reconnects a slow renderer.
          socket.send(JSON.stringify({type:'snapshot',sessionId:message.sessionId,
            seq:registry.getSequence(message.sessionId),snapshot:registry.getSnapshot(message.sessionId)}));
        }
      });
    });
    const http = createServer((request,response)=>{
      if(request.url==='/fixture.js'){response.setHeader('Content-Type','text/javascript');response.end(bundle.outputFiles[0].text);}
      else if(request.url==='/fixture.css'){response.setHeader('Content-Type','text/css');response.end(styles.css);}
      else if(request.url.startsWith('/api/')){response.setHeader('Content-Type','application/json');response.end('{"settings":{"locale":"en"}}');}
      else response.end(`<html><head><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script>window.benchmarkPort=${wss.address().port}</script><script src="/fixture.js"></script></body></html>`);
    });
    await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
    const page = await browser.newPage();
    const errors=[],transportEvents=[];page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.text().includes('[stream-trace] ws'))transportEvents.push(message.text());});
    try {
      await page.goto(`http://127.0.0.1:${http.address().port}`);
      const deadline=Date.now()+10000;
      while(subscribed<4){if(Date.now()>deadline)throw new Error(`Subscriptions unavailable: ${errors}`);await new Promise(resolve=>setTimeout(resolve,10));}
      const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');
      await cdp.send('Profiler.enable');await cdp.send('Profiler.start');
      const before=await cdp.send('Performance.getMetrics');
      // Identical four-stream text workload, 40 rounds at the legacy 100 ms cadence.
      // Server work/encoding is outside the measured browser renderer process.
      for(let round=0;round<40;round++){
        for(const id of ids)controllers.get(id).enqueue({type:workload==='mixed'&&round%10===0?'reasoning':'text',
          data:`${id} ${round}\n${(workload==='mixed'?'Measured paragraph. 一段完整的中文输出。':'Measured paragraph. ').repeat(paragraphRepeats)}\n`});
        if(workload==='mixed'&&round===20){
          controllers.get(ids[3]).enqueue({type:'tool_use',data:JSON.stringify({id:'large-tool',name:'Bash',input:{command:'fixture'}})});
          controllers.get(ids[3]).enqueue({type:'tool_output',data:'x'.repeat(10*1024*1024)});
        }
        await new Promise(resolve=>setTimeout(resolve,100));
        if(mode==='legacy')for(const socket of connections)for(const sessionId of ids)socket.send(JSON.stringify({type:'snapshot',sessionId,
          seq:registry.getSequence(sessionId),snapshot:registry.getSnapshot(sessionId)}));
      }
      const expected=Object.fromEntries(ids.map(id=>[id,registry.getSequence(id)]));
      try {
        await page.waitForFunction(expected=>Object.entries(expected).every(([id,seq])=>window.benchmarkSequences[id]===seq),expected,{timeout:30000});
      } catch (error) {
        throw new Error(`${mode} failed convergence: ${JSON.stringify({expected,actual:await page.evaluate(()=>window.benchmarkSequences),errors,transportEvents})}`,{cause:error});
      }
      await page.waitForTimeout(100);
      assert.ok((await page.locator('body').innerText()).includes('cpu-a 39'), 'The foreground final content must actually render');
      const after=await cdp.send('Performance.getMetrics');
      const {profile}=await cdp.send('Profiler.stop');
      const toolOutputLength=await page.evaluate(()=>window.benchmarkToolOutputLength());
      if(mode==='delta'&&workload==='mixed')assert.equal(toolOutputLength,10*1024*1024);
      if(mode==='delta'){assert.ok(maxFrameBytes<=64*1024);assert.ok(maxBufferedBytes<256*1024);}
      await writeFile(path.join(artifacts,`${mode}.cpuprofile`),JSON.stringify(profile));
      const duration=metrics=>metrics.metrics.find(metric=>metric.name==='TaskDuration').value;
      const layoutMetrics=Object.fromEntries(['LayoutCount','LayoutDuration','RecalcStyleCount','RecalcStyleDuration','ScriptDuration'].map(name=>[name,
        after.metrics.find(metric=>metric.name===name).value-before.metrics.find(metric=>metric.name===name).value]));
      if(errors.length)throw new Error(errors.join('\n'));
      results.push({mode,revision:versions[mode],componentBundleSha256:createHash('sha256').update(bundle.outputFiles[0].text).digest('hex'),
        rendererTaskSeconds:duration(after)-duration(before),transportBytes:bytes,maxFrameBytes,maxBufferedBytes,layoutMetrics,toolOutputLength,connections:connections.length,transportEvents});
      await page.screenshot({path:path.join(artifacts,`${mode}.png`)});
      console.log(JSON.stringify(results.at(-1)));
    } finally {
      clearInterval(heartbeat);await page.close();for(const server of servers)server.dispose();for(const socket of connections)socket.terminate();
      for(const controller of controllers.values())controller.close();await Promise.all(drains);registry.dispose();
      await Promise.all([new Promise(resolve=>wss.close(resolve)),new Promise(resolve=>http.close(resolve))]);
    }
  }
} finally { await browser.close(); }
const report={scope:'historical MessageList and transport component comparison; excludes full application shell and native App Nap',
  profilerEnabled:true,paragraphRepeats,workload,versions,results,
  rendererTaskReduction:1-results[1].rendererTaskSeconds/results[0].rendererTaskSeconds};
await writeFile(path.join(artifacts,'report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,artifacts},null,2));
assert.ok(report.rendererTaskReduction>=0.6,`Renderer component CPU reduction ${(report.rendererTaskReduction*100).toFixed(1)}% is below 60%`);
