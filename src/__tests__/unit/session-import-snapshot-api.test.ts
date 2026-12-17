import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDb, getDb } from '../../lib/db';
import { activateSessionStore } from '../../lib/session-store/activate';
import { withSessionWrite } from '../../lib/session-store/origins';
import { readAppHistory } from '../../lib/session-store/app-history';

test('repair endpoint freezes valid original data, rejects pending import, and hides local paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'repair-api-'));
  const previousHome = process.env.HOME;
  const previousData = process.env.ZERONE_DATA_DIR;
  process.env.HOME = dir;
  process.env.ZERONE_DATA_DIR = dir;
  closeDb();
  try {
    const db = getDb();
    withSessionWrite(db, changes => {
      db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sid'),('pending','pending-sid')");
      changes.create('old', 'pending');
      changes.create('pending', 'pending');
    });
    const legacyRoot = join(dir, '.agents', 'sessions');
    await mkdir(join(legacyRoot, 'sid'), {recursive:true});
    await writeFile(join(legacyRoot, 'sid', 'transcript.json'), 'broken');
    await activateSessionStore(db, {backupParent:join(dir,'backups'),legacyRoot,assertExclusiveStartup:()=>{}});
    const { POST } = await import('../../app/api/chat/sessions/[id]/import-snapshot/route');
    const call = (id:string) => POST(new Request('http://localhost/import-snapshot', {method:'POST'}), {params:Promise.resolve({id})});
    assert.equal((await call('missing')).status, 404);
    const bad = await call('old');
    assert.equal(bad.status, 409);
    assert.deepEqual(await bad.json(), {code:'IMPORT_SNAPSHOT_REBUILD_REFUSED'});
    assert.equal(bad.headers.get('Cache-Control'), 'no-store');
    await writeFile(join(legacyRoot, 'sid', 'transcript.json'), JSON.stringify({metadata:{id:'sid'},messages:[{id:'m',role:'user',content:'repaired'}]}));
    const repaired = await call('old');
    assert.equal(repaired.status, 200);
    assert.deepEqual(await repaired.json(), {ok:true});
    assert.equal(repaired.headers.get('Cache-Control'), 'no-store');
    await rm(join(legacyRoot,'sid'), {recursive:true});
    assert.equal((await readAppHistory(db,'old'))?.messages[0].content, 'repaired');
    assert.equal((await call('old')).status, 409);
    db.exec("INSERT INTO sdk_imports VALUES ('pending','pending-sid','original-operation','hash','{}','prepared',NULL)");
    assert.equal((await call('pending')).status, 409);
    assert.equal(db.prepare("SELECT operation_id FROM sdk_imports WHERE app_session_id='pending'").pluck().get(), 'original-operation');
  } finally {
    closeDb();
    if(previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if(previousData === undefined) delete process.env.ZERONE_DATA_DIR; else process.env.ZERONE_DATA_DIR = previousData;
    await rm(dir, {recursive:true,force:true});
  }
});
