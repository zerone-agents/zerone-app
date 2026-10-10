import { TODO_TURN_STARTED_EVENT } from './todo-panel-state';

/** Events invalidate the view; their payloads are never persisted todo state. */
export function subscribeTodoRefresh(target: EventTarget, sessionId: string, refresh: () => void): () => void {
  const scoped = (event: Event) => {
    if ((event as CustomEvent<{sessionId?: string}>).detail?.sessionId === sessionId) refresh();
  };
  const globalEvents = ['focus','online','session-updated'];
  const scopedEvents = ['tasks-updated',TODO_TURN_STARTED_EVENT];
  for (const name of globalEvents) target.addEventListener(name,refresh);
  for (const name of scopedEvents) target.addEventListener(name,scoped);
  return () => {
    for (const name of globalEvents) target.removeEventListener(name,refresh);
    for (const name of scopedEvents) target.removeEventListener(name,scoped);
  };
}
