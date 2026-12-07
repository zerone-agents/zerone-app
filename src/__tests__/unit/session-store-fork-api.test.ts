import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { POST } from '../../app/api/chat/fork/route';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { getDb, closeDb } from '../../lib/db/connection';
import { getSession } from '../../lib/db/sessions';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';

const request = (body: unknown) => new NextRequest('http://localhost/api/chat/fork', {method:'POST',body:JSON.stringify(body)});

test('point fork API preserves the Fork title marker and creates SDK history only through the selected identity', async () => {
  const db = getDb();
  const sourceTitle = 'Project discussion';
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  db.prepare('INSERT INTO chat_sessions(id, title) VALUES (?, ?)').run('fork-api', sourceTitle);
  registerNativeFixtureSessions(db);
  try {
    await appendAppMessage('fork-api','user','first');
    const selected = await appendAppMessage('fork-api','assistant','answer');
    await appendAppMessage('fork-api','user','future');
    const source = selected.sources[0];
    assert.equal((await POST(request({sessionId:'fork-api',rowid:1}))).status,400);
    const active = await createAppOperationRuntime('fork-api');
    try {
      assert.equal((await POST(request({sessionId:'fork-api',source}))).status,409);
    } finally { await active.close(); }
    assert.equal(db.prepare('SELECT count(*) FROM chat_sessions').pluck().get(),1);
    assert.equal((await POST(request({sessionId:'fork-api',source:{...source,recordId:'stale'}}))).status,409);
    assert.equal(db.prepare('SELECT count(*) FROM chat_sessions').pluck().get(),1);
    const compact = await createAppOperationRuntime('fork-api');
    try {
      const state = await compact.store.loadSession(source.sessionId);
      assert.ok(state);
      const branch = state.branches.find(value=>value.branchId===state.currentBranchId)!;
      const summary = {summaryRecordId:'fork-test-summary',covers:{branchId:branch.branchId,recordIds:branch.effective}};
      await compact.run(()=>compact.coordinator.execute(source.sessionId,{
        kind:'compact',expectedRevision:state.revision,changeSet:{kind:'compact',branchId:branch.branchId,
          newRecords:[{recordId:'fork-test-summary',message:{id:'fork-summary-message',role:'assistant',content:'summary including future'},actor:{kind:'sdk'},kind:'summary'}],
          summary,context:{segments:[{kind:'summary',...summary}]},
        },
      }));
    } finally { await compact.close(); }
    const original = await readAppHistory(db,'fork-api');
    const response = await POST(request({sessionId:'fork-api',source}));
    assert.equal(response.status,200);
    const result = await response.json();
    assert.equal(getSession(result.newSessionId)?.title, `${sourceTitle} (Fork)`);
    assert.equal(getSession('fork-api')?.title, sourceTitle);
    const target = await readAppHistory(db,result.newSessionId);
    assert.deepEqual(target?.messages.map(message=>message.content),['first','answer']);
    assert.deepEqual(await readAppHistory(db,'fork-api'),original);
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(),0);
    assert.equal(db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE state!='handed-off'").pluck().get(),0);
  } finally { closeDb(); }
});
