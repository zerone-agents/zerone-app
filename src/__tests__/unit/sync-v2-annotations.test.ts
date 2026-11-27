import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { writeAnnotation, readAnnotation } from '../../lib/session-store/annotations';
import { readSyncState } from '../../lib/sync/v2/state';
import { withSyncChanges } from '../../lib/sync/v2/changes';

test('main annotations version atomically while background and repeated values do not', async () => {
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
    assert.equal(readSyncState(db,'app')?.version,'1');
    withSyncChanges(db, () => {
      writeAnnotation(db,'app',identity('main'),{hidden:true});
      writeAnnotation(db,'app',identity('main'),{feedback:'positive'});
    });
    assert.equal(readSyncState(db,'app')?.version,'2');
    writeAnnotation(db,'app',identity('main'),{hidden:true});
    assert.equal(readSyncState(db,'app')?.version,'2');
    db.prepare('UPDATE cloud_sync_sessions SET current_version=?').run(BigInt('9223372036854775807'));
    assert.throws(() => writeAnnotation(db,'app',identity('main'),{hidden:false}), /version/i);
    assert.equal(readAnnotation(db,'app',identity('main'))?.hidden,true);
  } finally { db.close(); }
});
