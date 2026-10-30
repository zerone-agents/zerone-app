import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { getDb, closeDb, createSession, getSession, clearSessionMessages, truncateMessagesAfter, truncateMessagesAfterPreservingSdkSession } from '../../lib/db';
import { activateSessionStore } from '../../lib/session-store/activate';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { readAppHistory } from '../../lib/session-store/app-history';

test('obsolete session body writes reject before metadata changes under real activation barriers', async () => {
  const dir=await mkdtemp(join(tmpdir(),'obsolete-writes-'));
  const previous=process.env.ZERONE_DATA_DIR;
  process.env.ZERONE_DATA_DIR=dir;closeDb();
  try {
    const db=getDb();
    await activateSessionStore(db,{backupParent:join(dir,'backups'),legacyRoot:join(dir,'legacy'),assertExclusiveStartup:()=>{}});
    const session=createSession('Original title');
    await appendAppMessage(session.id,'user','authoritative prompt');
    const sid=getSession(session.id)?.sdk_session_id;
    for (const legacyDelete of [
      () => clearSessionMessages(session.id),
      () => truncateMessagesAfter(session.id, 0),
      () => truncateMessagesAfterPreservingSdkSession(session.id, 0),
    ]) assert.throws(legacyDelete, /Legacy message writes are disabled/);
    assert.equal(getSession(session.id)?.sdk_session_id, sid);
    const {PATCH}=await import('../../app/api/chat/sessions/[id]/route');
    for(const fields of [{clear_messages:true},{sdk_session_id:'replacement'},{cron_prompt:'invented prompt'}]) {
      const response=await PATCH(new NextRequest(`http://localhost/api/chat/sessions/${session.id}`,{
        method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'must not change',...fields}),
      }),{params:Promise.resolve({id:session.id})});
      assert.equal(response.status,400);
      assert.equal(getSession(session.id)?.title,'Original title');
      assert.equal(getSession(session.id)?.sdk_session_id,sid);
      assert.deepEqual((await readAppHistory(db,session.id))?.messages.map(message=>message.content),['authoritative prompt']);
    }
    const {POST}=await import('../../app/api/chat/system-notice/route');
    const retired=await POST();
    assert.equal(retired.status,410);
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(),0);
    assert.deepEqual((await readAppHistory(db,session.id))?.messages.map(message=>message.content),['authoritative prompt']);
    // Continuing a cron conversation only changes metadata; the original prompt
    // is already part of the SDK history and must not be appended a second time.
    const continued=await PATCH(new NextRequest(`http://localhost/api/chat/sessions/${session.id}`,{
      method:'PATCH',body:JSON.stringify({hidden:false,restore_workspace:true}),
    }),{params:Promise.resolve({id:session.id})});
    assert.equal(continued.status,200);
    assert.equal((await readAppHistory(db,session.id))?.messages.length,1);
  }finally{
    closeDb();if(previous===undefined)delete process.env.ZERONE_DATA_DIR;else process.env.ZERONE_DATA_DIR=previous;
    await rm(dir,{recursive:true,force:true});
  }
});
