import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { writeAnnotation, readAnnotation } from '../../lib/session-store/annotations';
import { withSessionWrite } from '../../lib/session-store/origins';

test('local annotations preserve independent feedback and visibility', async () => {
  const db = new Database(':memory:');
  try {
    initDb(db);
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','main')");
    const store = createTestSessionStore(db);
    for (const sid of ['main','background']) {
      db.prepare('INSERT INTO sdk_session_bindings VALUES (?,?,?)').run(sid,'app',sid);
      await store.commit(sid, prepareOperation(sid, { kind:'checkpoint', expectedRevision:null, changeSet:{
        kind:'checkpoint', branchId:'b', newRecords:[{
          recordId:sid, kind:'message', actor:{kind:'main'},
          message:{id:sid,role:'user',content:'hello'},
        }],
      } }));
    }
    const identity = (sid: string) => ({sessionId:sid,branchId:'b',messageId:sid,recordId:sid});
    writeAnnotation(db,'app',identity('background'),{hidden:true});
    withSessionWrite(db, () => {
      writeAnnotation(db,'app',identity('main'),{hidden:true});
      writeAnnotation(db,'app',identity('main'),{feedback:'positive'});
    });
    writeAnnotation(db,'app',identity('main'),{hidden:true});
    assert.equal(readAnnotation(db,'app',identity('main'))?.feedback,'positive');
    assert.equal(readAnnotation(db,'app',identity('background'))?.feedback,undefined);
    assert.equal(readAnnotation(db,'app',identity('main'))?.hidden,true);
  } finally { db.close(); }
});
