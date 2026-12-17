import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { getDb, closeDb } from '../../lib/db';
import { withSessionWrite } from '../../lib/session-store/origins';
import { ensureSessionImported } from '../../lib/session-store/legacy-import';
import { GET as archiveGET } from '../../app/api/chat/sessions/[id]/legacy/route';
import { GET as historyGET } from '../../app/api/chat/sessions/[id]/messages/route';
import { requireHistoryResponse, SessionHistoryLoadError } from '../../lib/session-history-response';

test('legacy API exposes only frozen unmapped entries; history import failures remain failures', async () => {
  const db = getDb(); const home = await mkdtemp(join(tmpdir(),'legacy-api-'));
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    withSessionWrite(db, changes => {
      db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sdk'),('missing','')");
      changes.create('old','pending'); changes.create('missing','pending');
    });
    db.exec("INSERT INTO messages(id,session_id,role,content,sdk_message_id) VALUES ('mapped','old','user','kept','m'),('unmapped','old','assistant','archived text',NULL)");
    const archive = (id:string,query='') => archiveGET(new NextRequest(`http://localhost/api/chat/sessions/${id}/legacy${query}`),{params:Promise.resolve({id})});
    assert.equal((await archive('old')).status,409);
    await mkdir(join(home,'sdk'));
    await writeFile(join(home,'sdk','transcript.json'),JSON.stringify({metadata:{id:'sdk'},messages:[{id:'m',role:'user',content:'kept'}]}));
    await ensureSessionImported({appSessionId:'old',sessionId:'sdk',rootSessionId:'sdk'},{db,baseDir:home});
    const response=await archive('old');
    assert.equal(response.status,200); assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await response.json(),{items:[{id:'unmapped',sources:[],kind:'message',blocks:['archived text']}],total:1,nextOffset:null});
    assert.equal((await archive('old','?offset=-1')).status,400);
    assert.equal((await archive('absent')).status,404);
    const failed=await historyGET(new NextRequest('http://localhost/api/chat/sessions/missing/messages'),{params:Promise.resolve({id:'missing'})});
    assert.equal(failed.status,409);
    await assert.rejects(requireHistoryResponse(failed),error=>error instanceof SessionHistoryLoadError&&error.translationKey==='legacy.importRequired');
    // A corrupted manifest must not silently become an empty or unrelated archive.
    db.exec("UPDATE sdk_imports SET manifest_hash='corrupt' WHERE app_session_id='old'");
    assert.equal((await archive('old')).status,500);
  } finally { closeDb(); await rm(home,{recursive:true,force:true}); }
});
