import assert from 'node:assert/strict';
import test from 'node:test';
import { closeDb, createSession, getDb } from '../../lib/db';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';
import { forkAppSession } from '../../lib/session-store/app-fork';

test('cutting an open tool pair leaves no fork session or binding', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  try {
    const app = createSession('source');
    const runtime = await createAppOperationRuntime(app.id);
    const sid = runtime.agentOptions.sessionId!;
    try {
      await runtime.run(() => runtime.coordinator.execute(sid,{kind:'checkpoint',expectedRevision:null,changeSet:{
        kind:'checkpoint',branchId:'main',newRecords:[
          {recordId:'r1',actor:{kind:'main'},message:{id:'m1',role:'assistant',content:[{type:'tool_use',id:'call',name:'Read',input:{}}]}},
          {recordId:'r2',actor:{kind:'main'},message:{id:'m2',role:'user',content:[{type:'tool_result',tool_use_id:'call',content:'ok'}]}}
        ]
      }}));
    } finally { await runtime.close(); }
    const inventory = () => [db.prepare('SELECT id,hidden FROM chat_sessions ORDER BY id').all(),db.prepare('SELECT * FROM sdk_session_bindings ORDER BY session_id').all()];
    const before = inventory();
    await assert.rejects(forkAppSession(app.id,{sessionId:sid,branchId:'main',messageId:'m1',recordId:'r1'}),/tool/i);
    assert.deepEqual(inventory(),before);
  } finally { closeDb(); }
});
