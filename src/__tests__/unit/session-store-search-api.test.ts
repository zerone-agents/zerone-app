import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { GET } from '../../app/api/search/sessions/[id]/route';
import { getDb, closeDb } from '../../lib/db';
import { appendAppMessage, reviseAppMessage } from '../../lib/session-store/app-operations';

test('session search reads SDK current messages and invalidates stale pages', async () => {
  const db=getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('search-api')");
  registerNativeFixtureSessions(db);
  const search=(cursor='')=>GET(new NextRequest(`http://localhost/api/search/sessions/search-api?q=${encodeURIComponent('测试')}&limit=1&cursor=${encodeURIComponent(cursor)}`),{params:Promise.resolve({id:'search-api'})});
  try {
    const first=await appendAppMessage('search-api','user','开始测试甲');
    await appendAppMessage('search-api','user','开始测试乙');
    const response=await search();
    assert.equal(response.status,200);
    const page=await response.json();
    assert.equal(page.total,2);
    assert.equal(page.results[0].messageId,first.id);
    assert.ok(page.nextCursor);
    assert.equal((await (await search(page.nextCursor)).json()).results[0].content,'开始测试乙');
    await reviseAppMessage('search-api',first.sources[0],'不再匹配');
    assert.equal((await search(page.nextCursor)).status,409);
    assert.equal((await (await search()).json()).total,1);
  } finally {closeDb();}
});
