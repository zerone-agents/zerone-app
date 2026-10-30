import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET } from '../../app/api/search/sessions/route';
import { getDb, closeDb } from '../../lib/db';
import { appendAppMessage } from '../../lib/session-store/app-operations';

test('global search finds SDK bodies and excludes hidden or archived sessions', async () => {
  const db=getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,title,working_directory) VALUES ('a','Alpha','/one'),('b','Beta','/two'),('c','Hidden','/one'),('d','Archived','/one'); UPDATE chat_sessions SET hidden=1 WHERE id='c'; UPDATE chat_sessions SET status='archived' WHERE id='d'");
  registerNativeFixtureSessions(db);
  try {
    const first=await appendAppMessage('a','user','needle SDK');
    for(const id of ['b','c','d']) await appendAppMessage(id,'user','needle other');
    const search=(extra='')=>GET(new NextRequest(`http://localhost/api/search/sessions?q=needle${extra}`));
    const all=await (await search()).json();
    assert.equal(all.results.length,2);
    assert.equal(all.results.find((r:{sessionId:string})=>r.sessionId==='a').messageId,first.id);
    assert.deepEqual((await (await search('&workspace=%2Fone')).json()).results.map((r:{sessionId:string})=>r.sessionId),['a']);
    const page=await (await search('&limit=1')).json();
    assert.ok(page.nextCursor);
    db.prepare("UPDATE chat_sessions SET title='Renamed' WHERE id='a'").run();
    assert.equal((await search(`&cursor=${encodeURIComponent(page.nextCursor)}`)).status,409);
  } finally {closeDb();}
});
