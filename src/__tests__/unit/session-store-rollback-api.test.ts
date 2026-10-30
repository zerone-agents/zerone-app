import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { POST } from '../../app/api/chat/rollback/route';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { getDb, closeDb } from '../../lib/db/connection';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';

const request = (body: unknown) => new NextRequest('http://localhost/api/chat/rollback', {method:'POST',body:JSON.stringify(body)});

test('rollback API uses exact SDK identity and rejects legacy rowid targeting', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('rollback-api')");
  registerNativeFixtureSessions(db);
  try {
    const message = await appendAppMessage('rollback-api','user','retry me');
    assert.equal((await POST(request({sessionId:'rollback-api',rowid:1}))).status,400);
    const source = message.sources[0];
    assert.equal((await POST(request({sessionId:'rollback-api',source:{...source,sessionId:'foreign'}}))).status,409);
    const active = await createAppOperationRuntime('rollback-api');
    try {
      assert.equal((await POST(request({sessionId:'rollback-api',source}))).status,409);
    } finally { await active.close(); }
    const preview = await POST(request({sessionId:'rollback-api',source,dryRun:true}));
    assert.equal(preview.status,200);
    assert.equal((await preview.json()).filesChanged,false);
    const result = await POST(request({sessionId:'rollback-api',source}));
    assert.equal(result.status,200);
    assert.equal((await result.json()).promptToRestore,'retry me');
    assert.equal((await POST(request({sessionId:'rollback-api',source}))).status,409);
  } finally { closeDb(); }
});
