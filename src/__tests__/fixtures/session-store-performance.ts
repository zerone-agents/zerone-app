/** Run with the unit setup import: it installs a disposable HOME and data root. */
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { rollbackAppMessage } from '../../lib/session-store/app-operations';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MessageRecord } from '@zerone-agent/agent-sdk/store';
import { getDb, closeDb, createSession } from '../../lib/db';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';
import { readAppHistory } from '../../lib/session-store/app-history';

async function main() {
  if (process.env.ZERONE_TEST_DATA_DIR_OWNER_PID !== String(process.pid)) throw new Error('Disposable unit setup required');
  const mixed = process.argv.includes('--image-branches');
  const counts = process.argv.slice(2).filter(arg => arg !== '--image-branches').map(Number);
  const png = mixed ? await sharp(randomBytes(256*256*3), {raw:{width:256,height:256,channels:3}}).png().toBuffer() : null;
  if (!counts.length || counts.some(count=>!Number.isSafeInteger(count)||count<50||count>20000)) throw new Error('Specify record counts from 50 to 20000');
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  try {
    for (const count of counts) {
      const session=createSession(`Performance ${count}`);
      const beforeSeed=process.memoryUsage();
      const runtime=await createAppOperationRuntime(session.id);
      let commitMs:number;
      const sid = runtime.agentOptions.sessionId!;
      try {
        const records:MessageRecord[]=Array.from({length:count},(_,index)=>({recordId:`${session.id}-r${index}`,messageId:`${session.id}-m${index}`,kind:'message',actor:{kind:'main'},createdAt:'2026-10-30T00:00:00Z',message:{id:`${session.id}-m${index}`,role:index%2?'assistant':'user',content:`${index}: ${'synthetic history '.repeat(64)}`}}));
        if (png) {
          for (let i=0; i<count; i+=20) records[i].message.content = [
            {type:'text',text:String(i)}, {type:'image',source:{type:'base64',media_type:'image/png',data:png.toString('base64')}}
          ];
        }
        const started=performance.now();
        await runtime.run(()=>runtime.coordinator.execute(runtime.agentOptions.sessionId!,{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'main',newRecords:records}}));
        commitMs=performance.now()-started;
      } finally {await runtime.close();}
      const afterSeed=process.memoryUsage();
      let visibleCount=count;
      let rollbackMs=0;
      if (png) {
        const index=Math.floor(count/4)*2;
        const start=performance.now();
        await rollbackAppMessage(session.id,{sessionId:sid,branchId:'main',messageId:session.id+'-m'+index,recordId:session.id+'-r'+index});
        rollbackMs=performance.now()-start;
        visibleCount=index;
      }
      const samples:number[]=[];
      for(let run=0;run<6;run++) {
        const started=performance.now();const history=await readAppHistory(db,session.id,{limit:50});samples.push(performance.now()-started);
        assert.ok(history);assert.equal(history.messages.length,Math.min(50,visibleCount));assert.ok(history.messages.at(-1)?.content.startsWith(`${visibleCount-1}: `));
        if (png) {
          const images=history.messages.filter(message=>message.content.startsWith('['));
          const expectedIds = Array.from({length: Math.min(50, visibleCount)}, (_, offset) => visibleCount - Math.min(50, visibleCount) + offset)
            .filter(index => index % 20 === 0).map(index => session.id + '-m' + index);
          assert.deepEqual(images.map(message => message.sdk_message_id), expectedIds);
          for (const message of images) assert.equal(JSON.parse(message.content).find((block:{type:string})=>block.type==='image').source.data,png.toString('base64'));
        }
      }
      const dbPath=join(process.env.ZERONE_DATA_DIR!,'zerone.db');
      console.log(JSON.stringify({records:count,visibleCount,imageBytes:png?.length??0,rollbackMs,peakRssKiB:process.resourceUsage().maxRSS,repeatedTextBytesPerRecord:Buffer.byteLength('synthetic history '.repeat(64)),commitMs,firstReadMs:samples[0],warmReadMs:samples.slice(1),memory:{beforeSeed,afterSeed,afterReads:process.memoryUsage()},databaseBytes:statSync(dbPath).size,walBytes:existsSync(dbPath+'-wal')?statSync(dbPath+'-wal').size:0}));
    }
  } finally {closeDb();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
