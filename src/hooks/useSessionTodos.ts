'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { shouldApplyTodoFetchResult, shouldClearTodosOnNextTurn, TODO_TURN_STARTED_EVENT } from '@/lib/todo-panel-state';
import type { TaskItem } from '@/types';

interface OptimisticTodo {
  id: string;
  content: string;
  status: string;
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
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const fetchGeneration = useRef(0);

  const fetchTasks = useCallback(async () => {
    if (!sessionId || !enabled) return;
    const requestGeneration = fetchGeneration.current;
    try {
      const response = await fetch(`/api/tasks?session_id=${encodeURIComponent(sessionId)}`);
      if (!response.ok) return;
      const data = await response.json();
      if (!shouldApplyTodoFetchResult(requestGeneration, fetchGeneration.current)) return;
      setTasks((data.tasks || []).filter((task: TaskItem) => task.source === 'sdk'));
    } catch {
      // Keep the last known list when the local API is temporarily unavailable.
    }
  }, [enabled, sessionId]);

  const applyOptimisticTodos = useCallback((todos: OptimisticTodo[]) => {
    if (!sessionId || !enabled) return;
    const now = new Date().toISOString();
    setTasks(todos.map((todo, index) => ({
      id: `sdk-${sessionId}-${todo.id}`,
      session_id: sessionId,
      title: todo.content,
      status: mapStatus(todo.status),
      description: null,
      source: 'sdk',
      sort_order: index,
      created_at: now,
      updated_at: now,
    })));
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
    if (!enabled) return;
    const handleTurnStarted = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
      if (detail?.sessionId !== sessionId) return;
      fetchGeneration.current += 1;
      setTasks((current) => shouldClearTodosOnNextTurn(current) ? [] : current);
    };
    window.addEventListener(TODO_TURN_STARTED_EVENT, handleTurnStarted);
    return () => window.removeEventListener(TODO_TURN_STARTED_EVENT, handleTurnStarted);
  }, [enabled, sessionId]);

  return tasks;
}
