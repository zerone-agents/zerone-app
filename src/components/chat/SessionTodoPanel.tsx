'use client';

import { useState, useEffect, useCallback } from 'react';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { CaretDown, Check } from '@/components/ui/icon';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import type { TaskItem } from '@/types';

const COLLAPSED_KEY = 'yione:todo-panel-collapsed';

export function SessionTodoPanel() {
  const { sessionId } = usePanel();
  const { t } = useTranslation();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    try { return localStorage.getItem(COLLAPSED_KEY) === 'true'; } catch { return false; }
  });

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

  useEffect(() => {
    const raf = requestAnimationFrame(() => fetchTasks());
    window.addEventListener('tasks-updated', fetchTasks);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('tasks-updated', fetchTasks);
    };
  }, [fetchTasks]);

  const handleOpenChange = (open: boolean) => {
    setCollapsed(!open);
    try { localStorage.setItem(COLLAPSED_KEY, String(!open)); } catch { /* ignore */ }
  };

  if (tasks.length === 0) return null;

  const completed = tasks.filter(t => t.status === 'completed').length;

  return (
    <Collapsible
      open={!collapsed}
      onOpenChange={handleOpenChange}
      className="border-t border-border/40"
    >
      <CollapsibleTrigger asChild>
        <div className="flex items-center gap-1.5 px-3 py-1.5 cursor-pointer select-none hover:bg-muted/50 text-xs text-muted-foreground">
          <CaretDown
            size={12}
            weight="fill"
            className={cn(
              'shrink-0 transition-transform duration-200',
              collapsed && '-rotate-90'
            )}
          />
          <span className="flex-1 font-medium text-foreground">
            {t('todos.title')}
          </span>
          <span>{completed}/{tasks.length}</span>
        </div>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="max-h-[240px] overflow-y-auto px-2 pb-2">
          {tasks.map(task => (
            <div
              key={task.id}
              className="flex items-center gap-2 h-6 px-1 text-xs"
            >
              <StatusIcon status={task.status} />
              <span
                className={cn(
                  'flex-1 truncate',
                  task.status === 'completed' && 'text-muted-foreground line-through',
                  task.status === 'failed' && 'text-muted-foreground line-through',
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
        <span className="h-2 w-2 shrink-0 rounded-full bg-foreground animate-pulse" />
      );
    case 'completed':
      return (
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
          <Check size={8} weight="bold" />
        </span>
      );
    case 'failed':
      return (
        <span className="h-2 w-2 shrink-0 rounded-full border border-muted-foreground/40" />
      );
    default:
      return (
        <span className="h-2 w-2 shrink-0 rounded-full border border-muted-foreground/40" />
      );
  }
}
