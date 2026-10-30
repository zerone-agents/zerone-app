import { getDb, getSession, getTasksBySession } from '../db';
import { createSQLiteSessionStore } from './sqlite-store';
import { prepareAppSessionAccess } from './first-access';
import { assertSessionStoreReady } from './cutover';
import type { TaskItem } from '@/types';

/** SDK task rows are a read projection, never a second durable todo list. */
export async function readAppTasks(appSessionId: string): Promise<TaskItem[]> {
  const db = getDb();
  assertSessionStoreReady(db);
  const session = getSession(appSessionId);
  if (!session) return [];
  await prepareAppSessionAccess(db, appSessionId);
  const manual = getTasksBySession(appSessionId).filter(task=>task.source !== 'sdk');
  if (!session.sdk_session_id) return manual;
  const store = createSQLiteSessionStore(db,{now:Date.now,authorization:'required',receiptRetentionMs:Infinity});
  const todos = await store.loadTodos(session.sdk_session_id);
  return [...manual,...todos.map((todo,index): TaskItem => ({
    id:`sdk-${appSessionId}-${index}`,session_id:appSessionId,title:todo.content,
    status:todo.status,description:null,source:'sdk',
    created_at:session.created_at,updated_at:session.updated_at,
  }))];
}
