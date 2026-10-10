import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeStream } from '../../lib/bridge/conversation-engine/consume-stream';
import { createSession, getDb, getMessages, getSession, updateSdkSessionId } from '../../lib/db';
import type { AgentRuntimeEvent } from '../../types';

test('bridge stream consumption never mirrors SDK bodies, ownership or todos', async () => {
  const session=createSession('bridge SDK authority');
  updateSdkSessionId(session.id,'bound-session');
  const events:AgentRuntimeEvent[]=[
    {type:'status',data:JSON.stringify({session_id:'untrusted-event-session'})},
    {type:'text',data:'bridge answer'},
    {type:'task_update',data:JSON.stringify({session_id:'bound-session',todos:[{content:'work',status:'pending',activeForm:'working'}]})},
    {type:'result',data:JSON.stringify({session_id:'untrusted-event-session'})},
  ];
  const result=await consumeStream({sessionId:session.id,stream:new ReadableStream({start(controller){for(const event of events) controller.enqueue(event);controller.close();}})});
  assert.equal(result.responseText,'bridge answer');
  assert.equal(result.hasError,false);
  assert.deepEqual(getMessages(session.id).messages,[]);
  assert.equal(getSession(session.id)?.sdk_session_id,'bound-session');
  assert.equal(getDb().prepare("SELECT count(*) FROM tasks WHERE session_id=? AND source='sdk'").pluck().get(session.id),0);
});
