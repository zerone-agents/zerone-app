'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { shouldApplyTodoFetchResult } from '@/lib/todo-panel-state';
import { subscribeTodoRefresh } from '@/lib/todo-refresh';
import type { TaskItem } from '@/types';

const MAX_CACHED_SESSIONS = 10;
const GLOBAL_TODO_CACHE_KEY = '__zerone_session_todo_cache__' as const;
const todoCache: Map<string, TaskItem[]> =
  ((globalThis as Record<string, unknown>)[GLOBAL_TODO_CACHE_KEY] as Map<string, TaskItem[]> | undefined)
  ?? new Map<string, TaskItem[]>();
(globalThis as Record<string, unknown>)[GLOBAL_TODO_CACHE_KEY] = todoCache;

function readCachedTasks(sessionId: string | undefined): TaskItem[] {
  if (!sessionId) return [];
  return todoCache.get(sessionId) ?? [];
}

function cacheTasks(sessionId: string, tasks: TaskItem[]): TaskItem[] {
  todoCache.delete(sessionId);
  todoCache.set(sessionId, tasks);
  if (todoCache.size > MAX_CACHED_SESSIONS) {
    const oldest = todoCache.keys().next().value as string | undefined;
    if (oldest) todoCache.delete(oldest);
  }
  return tasks;
}

export function useSessionTodos(sessionId: string | undefined, enabled = true) {
  const [taskState, setTaskState] = useState<{ sessionId: string | undefined; tasks: TaskItem[] }>(() => ({
    sessionId,
    tasks: readCachedTasks(sessionId),
  }));
  const tasks = taskState.sessionId === sessionId ? taskState.tasks : readCachedTasks(sessionId);
  const fetchGeneration = useRef(0);

  const fetchTasks = useCallback(async () => {
    if (!sessionId || !enabled) return;
    const requestGeneration = ++fetchGeneration.current;
    try {
      const response = await fetch(`/api/tasks?session_id=${encodeURIComponent(sessionId)}`);
      if (!response.ok) return;
      const data = await response.json();
      if (!shouldApplyTodoFetchResult(requestGeneration, fetchGeneration.current)) return;
      const nextTasks = (data.tasks || []).filter((task: TaskItem) => task.source === 'sdk');
      setTaskState({ sessionId, tasks: cacheTasks(sessionId, nextTasks) });
    } catch {
      // Keep the last known list when the local API is temporarily unavailable.
    }
  }, [enabled, sessionId]);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    const stop = subscribeTodoRefresh(window,sessionId,()=>void fetchTasks());
    const animationFrame = requestAnimationFrame(() => void fetchTasks());
    return () => {
      fetchGeneration.current += 1;
      cancelAnimationFrame(animationFrame);
      stop();
    };
  }, [enabled, fetchTasks, sessionId]);

  return tasks;
}
