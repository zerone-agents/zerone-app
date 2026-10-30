import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { createSessionManagerV2 } from '@zerone-agent/agent-sdk/store';
import { GET, PUT } from '../../app/api/tasks/route';
import { PATCH, DELETE } from '../../app/api/tasks/[id]/route';
import { getDb, closeDb, createTask, updateTask, deleteTask, getTask } from '../../lib/db';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';

test('task API reads SDK todos without creating a task mirror', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('todo-api')");
  registerNativeFixtureSessions(db);
  try {
    createTask('todo-api','manual task');
    const runtime = await createAppOperationRuntime('todo-api');
    try {
      const manager = createSessionManagerV2({store:runtime.store,coordinator:runtime.coordinator});
      await runtime.run(()=>manager.saveTodos(runtime.agentOptions.sessionId!,[{content:'SDK task',status:'pending',priority:'medium'}]));
    } finally { await runtime.close(); }
    const result = await GET(new NextRequest('http://localhost/api/tasks?session_id=todo-api'));
    assert.equal(result.status,200);
    const {tasks} = await result.json();
    assert.deepEqual(tasks.map((task:{title:string})=>task.title),['manual task','SDK task']);
    assert.equal(db.prepare("SELECT count(*) FROM tasks WHERE source='sdk'").pluck().get(),0);
    const stale = createTask('todo-api','obsolete mirror');
    db.prepare("UPDATE tasks SET source='sdk' WHERE id=?").run(stale.id);
    assert.equal(updateTask(stale.id,{title:'must not update'}),undefined);
    assert.equal(deleteTask(stale.id),false);
    assert.equal(getTask(stale.id)?.title,'obsolete mirror');
    const context = {params:Promise.resolve({id:stale.id})};
    assert.equal((await PATCH(new NextRequest('http://localhost/api/tasks/stale',{method:'PATCH',body:JSON.stringify({title:'blocked'})}),context)).status,409);
    assert.equal((await DELETE(new NextRequest('http://localhost/api/tasks/stale',{method:'DELETE'}),context)).status,409);
    const manual = createTask('todo-api','editable');
    assert.equal(updateTask(manual.id,{title:'edited'})?.title,'edited');
    assert.equal(deleteTask(manual.id),true);
    const refreshed = await GET(new NextRequest('http://localhost/api/tasks?session_id=todo-api'));
    assert.deepEqual((await refreshed.json()).tasks.map((task:{title:string})=>task.title),['manual task','SDK task']);
    const obsolete = await PUT();
    assert.equal(obsolete.status,410);
  } finally { closeDb(); }
});
