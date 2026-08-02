'use client';

import { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { CaretDown, CheckCircle, Circle, SpinnerGap, XCircle } from '@/components/ui/icon';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { shouldClearTodosOnNextTurn, TODO_TURN_STARTED_EVENT } from '@/lib/todo-panel-state';
import { cn } from '@/lib/utils';
import type { TaskItem } from '@/types';

interface OptimisticTodo {
  id: string;
  content: string;
  status: string;
}

const COLLAPSED_KEY = 'zerone:todo-panel-collapsed';
const COLLAPSED_EVENT = 'todo-panel-collapse-change';

function subscribeCollapse(cb: () => void) {
  window.addEventListener(COLLAPSED_EVENT, cb);
  return () => window.removeEventListener(COLLAPSED_EVENT, cb);
}

function getCollapsedSnapshot(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === 'true'; } catch { return false; }
}

function getCollapsedServerSnapshot(): boolean {
  return false;
}

function setCollapsed(value: boolean) {
  try { localStorage.setItem(COLLAPSED_KEY, String(value)); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent(COLLAPSED_EVENT));
}

export function SessionTodoPanel() {
  const { sessionId } = usePanel();
  const { t } = useTranslation();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const collapsed = useSyncExternalStore(subscribeCollapse, getCollapsedSnapshot, getCollapsedServerSnapshot);

  const fetchTasks = useCallback(async () => {
    if (!sessionId) return;
    try {
      const res = await fetch(`/api/tasks?session_id=${encodeURIComponent(sessionId)}`);
      if (res.ok) {
        const data = await res.json();
        const sdkTasks = (data.tasks || []).filter((t: TaskItem) => t.source === 'sdk');
        setTasks(sdkTasks);
      }
    } catch {
      // silently fail
    }
  }, [sessionId]);

  const mapStatus = (s: string): TaskItem['status'] => {
    switch (s) {
      case 'completed': return 'completed';
      case 'in_progress': return 'in_progress';
      case 'cancelled': return 'cancelled';
      default: return 'pending';
    }
  };

  const applyOptimisticTodos = useCallback((todos: OptimisticTodo[]) => {
    if (!sessionId) return;
    const now = new Date().toISOString();
    const optimisticTasks: TaskItem[] = todos.map((todo, index) => ({
      id: `sdk-${sessionId}-${todo.id}`,
      session_id: sessionId,
      title: todo.content,
      status: mapStatus(todo.status),
      description: null,
      source: 'sdk',
      sort_order: index,
      created_at: now,
      updated_at: now,
    }));
    setTasks(optimisticTasks);
  }, [sessionId]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as { sessionId?: string; todos?: OptimisticTodo[] } | undefined;
      if (detail?.sessionId !== sessionId) return;
      if (detail?.todos?.length) {
        applyOptimisticTodos(detail.todos);
      }
      fetchTasks();
    };
    const raf = requestAnimationFrame(() => fetchTasks());
    window.addEventListener('tasks-updated', handler);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('tasks-updated', handler);
    };
  }, [fetchTasks, applyOptimisticTodos, sessionId]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
      if (detail?.sessionId !== sessionId) return;
      setTasks((current) => shouldClearTodosOnNextTurn(current) ? [] : current);
    };
    window.addEventListener(TODO_TURN_STARTED_EVENT, handler);
    return () => window.removeEventListener(TODO_TURN_STARTED_EVENT, handler);
  }, [sessionId]);

  const handleOpenChange = (open: boolean) => {
    setCollapsed(!open);
  };

  if (tasks.length === 0) return null;

  const completed = tasks.filter(t => t.status === 'completed').length;

  return (
    <Collapsible
      open={!collapsed}
      onOpenChange={handleOpenChange}
    >
      <CollapsibleTrigger asChild>
        <div className="flex items-center gap-1.5 px-2 py-1.5 cursor-pointer select-none font-mono bg-primary/5 hover:bg-primary/10 text-[13px] text-primary/80">
          <CaretDown
            size={13}
            weight="fill"
            className={cn(
              'shrink-0 transition-transform duration-200 text-primary/80',
              collapsed && '-rotate-90'
            )}
          />
          <span className="flex-1 font-medium text-primary/80">
            {t('todos.title')}
          </span>
          <span>{completed}/{tasks.length}</span>
        </div>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="max-h-[240px] overflow-y-auto px-1 pb-1">
          {tasks.map(task => (
            <div
              key={task.id}
              className="flex items-start gap-2 px-1 py-0.5 text-[12px] font-mono leading-[20px]"
            >
              <span className="mt-[3px]">
                <StatusIcon status={task.status} />
              </span>
              <span
                className={cn(
                  'flex-1 break-words',
                task.status === 'completed' && 'text-muted-foreground line-through',
                task.status === 'cancelled' && 'text-muted-foreground line-through',
                task.status === 'in_progress' && 'font-medium',
                )}
              >
                {task.title}
              </span>
            </div>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function StatusIcon({ status }: { status: TaskItem['status'] }) {
  switch (status) {
    case 'in_progress':
      return (
        <SpinnerGap
          size={13}
          weight="bold"
          className="shrink-0 animate-spin text-muted-foreground"
        />
      );
    case 'completed':
      return (
        <CheckCircle
          size={13}
          weight="fill"
          className="shrink-0 text-muted-foreground"
        />
      );
    case 'cancelled':
      return (
        <XCircle
          size={13}
          weight="fill"
          className="shrink-0 text-muted-foreground"
        />
      );
    default:
      return (
        <Circle
          size={13}
          weight="regular"
          className="shrink-0 text-muted-foreground"
        />
      );
  }
}
