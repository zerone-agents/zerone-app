'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { shouldApplyTodoFetchResult, shouldClearTodosOnNextTurn, TODO_TURN_STARTED_EVENT } from '@/lib/todo-panel-state';
import type { TaskItem } from '@/types';

interface OptimisticTodo {
  id: string;
  content: string;
  status: string;
}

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

function mapStatus(status: string): TaskItem['status'] {
  switch (status) {
    case 'completed': return 'completed';
    case 'in_progress': return 'in_progress';
    case 'cancelled': return 'cancelled';
    default: return 'pending';
  }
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
    const requestGeneration = fetchGeneration.current;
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

  const applyOptimisticTodos = useCallback((todos: OptimisticTodo[]) => {
    if (!sessionId || !enabled) return;
    const now = new Date().toISOString();
    const nextTasks = todos.map((todo, index) => ({
      id: `sdk-${sessionId}-${todo.id}`,
      session_id: sessionId,
      title: todo.content,
      status: mapStatus(todo.status),
      description: null,
      source: 'sdk' as const,
      sort_order: index,
      created_at: now,
      updated_at: now,
    }));
    setTaskState({ sessionId, tasks: cacheTasks(sessionId, nextTasks) });
  }, [enabled, sessionId]);

  useEffect(() => {
    if (!enabled) return;
    const handleTasksUpdated = (event: Event) => {
      const detail = (event as CustomEvent).detail as { sessionId?: string; todos?: OptimisticTodo[] } | undefined;
      if (detail?.sessionId !== sessionId) return;
      if (detail?.todos) applyOptimisticTodos(detail.todos);
      void fetchTasks();
    };
    const animationFrame = requestAnimationFrame(() => void fetchTasks());
    window.addEventListener('tasks-updated', handleTasksUpdated);
    return () => {
      cancelAnimationFrame(animationFrame);
      window.removeEventListener('tasks-updated', handleTasksUpdated);
    };
  }, [applyOptimisticTodos, enabled, fetchTasks, sessionId]);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    const activeSessionId = sessionId;
    const handleTurnStarted = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
      if (detail?.sessionId !== activeSessionId) return;
      fetchGeneration.current += 1;
      setTaskState((current) => {
        const currentTasks = current.sessionId === activeSessionId ? current.tasks : readCachedTasks(activeSessionId);
        const nextTasks = shouldClearTodosOnNextTurn(currentTasks) ? [] : currentTasks;
        return { sessionId: activeSessionId, tasks: cacheTasks(activeSessionId, nextTasks) };
      });
    };
    window.addEventListener(TODO_TURN_STARTED_EVENT, handleTurnStarted);
    return () => window.removeEventListener(TODO_TURN_STARTED_EVENT, handleTurnStarted);
  }, [enabled, sessionId]);

  return tasks;
}
