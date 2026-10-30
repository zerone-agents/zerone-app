/** Run with the unit setup import: it installs a disposable HOME and data root. */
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
  const counts = process.argv.slice(2).map(Number);
  if (!counts.length || counts.some(count=>!Number.isSafeInteger(count)||count<50||count>20000)) throw new Error('Specify record counts from 50 to 20000');
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  try {
    for (const count of counts) {
      const session=createSession(`Performance ${count}`);
      const beforeSeed=process.memoryUsage();
      const runtime=await createAppOperationRuntime(session.id);
      let commitMs:number;
      try {
        const records:MessageRecord[]=Array.from({length:count},(_,index)=>({recordId:`${session.id}-r${index}`,messageId:`${session.id}-m${index}`,kind:'message',actor:{kind:'main'},createdAt:'2026-10-30T00:00:00Z',message:{id:`${session.id}-m${index}`,role:index%2?'assistant':'user',content:`${index}: ${'synthetic history '.repeat(64)}`}}));
        const started=performance.now();
        await runtime.run(()=>runtime.coordinator.execute(runtime.agentOptions.sessionId!,{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'main',newRecords:records}}));
        commitMs=performance.now()-started;
      } finally {await runtime.close();}
      const afterSeed=process.memoryUsage();
      const samples:number[]=[];
      for(let run=0;run<6;run++) {
        const started=performance.now();const history=await readAppHistory(db,session.id,{limit:50});samples.push(performance.now()-started);
        assert.ok(history);assert.equal(history.messages.length,50);assert.ok(history.messages.at(-1)?.content.startsWith(`${count-1}: `));
      }
      const dbPath=join(process.env.ZERONE_DATA_DIR!,'zerone.db');
      console.log(JSON.stringify({records:count,repeatedTextBytesPerRecord:Buffer.byteLength('synthetic history '.repeat(64)),commitMs,firstReadMs:samples[0],warmReadMs:samples.slice(1),memory:{beforeSeed,afterSeed,afterReads:process.memoryUsage()},databaseBytes:statSync(dbPath).size,walBytes:existsSync(dbPath+'-wal')?statSync(dbPath+'-wal').size:0}));
    }
  } finally {closeDb();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
