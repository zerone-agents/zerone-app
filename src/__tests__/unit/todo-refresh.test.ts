import assert from 'node:assert/strict';
import test from 'node:test';
import { subscribeTodoRefresh } from '../../lib/todo-refresh';

test('todo refresh follows focus, online and own-session changes, and stops after cleanup', () => {
  const events = new EventTarget();
  let reads = 0;
  const stop = subscribeTodoRefresh(events,'current',()=>{reads++;});
  events.dispatchEvent(new Event('focus'));
  events.dispatchEvent(new Event('online'));
  events.dispatchEvent(new CustomEvent('tasks-updated',{detail:{sessionId:'other'}}));
  assert.equal(reads,2);
  events.dispatchEvent(new CustomEvent('tasks-updated',{detail:{sessionId:'current',todos:[{content:'not trusted'}]}}));
  events.dispatchEvent(new CustomEvent('todo-turn-started',{detail:{sessionId:'current'}}));
  events.dispatchEvent(new Event('session-updated'));
  assert.equal(reads,5);
  stop();
  for (const name of ['focus','online','session-updated','tasks-updated','todo-turn-started']) {
    events.dispatchEvent(new CustomEvent(name,{detail:{sessionId:'current'}}));
  }
  assert.equal(reads,5);
});
