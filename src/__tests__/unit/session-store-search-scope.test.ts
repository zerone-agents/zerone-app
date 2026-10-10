import assert from 'node:assert/strict';
import test from 'node:test';
import { getDb, closeDb } from '../../lib/db';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { createBackgroundSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { searchHistory } from '../../lib/session-store/search';
import { writeAnnotation } from '../../lib/session-store/annotations';

test('chat search excludes background scope messages and hidden main records', async () => {
  const db=getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('search-scope')");
  try {
    const main=await appendAppMessage('search-scope','user','needle main');
    const background=await createBackgroundSessionRuntime({kind:'chat',appSessionId:'search-scope'});
    try {
      const sid=background.agentOptions.sessionId!;
      await background.run(()=>appendSessionMessage(background.store,background.coordinator,{appSessionId:'search-scope',sessionId:sid,rootSessionId:sid},{role:'user',content:'needle background'},true));
    } finally {await background.close();}
    assert.deepEqual(searchHistory(db,'search-scope','needle').map(hit=>hit.identity),main.sources);
    writeAnnotation(db,'search-scope',main.sources[0],{hidden:true});
    assert.deepEqual(searchHistory(db,'search-scope','needle'),[]);
  } finally {closeDb();}
});
