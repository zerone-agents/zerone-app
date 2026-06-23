'use client';

import { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { CaretDown } from '@/components/ui/icon';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import type { TaskItem } from '@/types';

const COLLAPSED_KEY = 'yione:todo-panel-collapsed';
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
        <div className="flex items-center gap-1.5 px-2 py-1.5 cursor-pointer select-none font-mono bg-muted/40 hover:bg-muted/50 text-[13px] text-muted-foreground">
          <CaretDown
            size={13}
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
              className="flex items-start gap-2 px-1 py-0.5 text-[13px] font-mono leading-[20px]"
            >
              <span className="shrink-0 mt-[3.5px] text-muted-foreground">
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
        <span className="relative flex shrink-0 items-center justify-center h-[13px] w-[13px]">
          <span className="absolute inset-0 rounded-full bg-muted-foreground" />
          <span className="relative rounded-full h-1 w-1 bg-background" />
        </span>
      );
    case 'completed':
      return (
        <span className="flex shrink-0 items-center justify-center h-[13px] w-[13px] rounded-full bg-muted-foreground text-background">
          <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.5 6l2.5 2.5 4.5-5" />
          </svg>
        </span>
      );
    case 'cancelled':
      return (
        <span className="flex shrink-0 items-center justify-center h-[13px] w-[13px] rounded-full bg-muted-foreground text-background">
          <svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M3 3l6 6M9 3l-6 6" />
          </svg>
        </span>
      );
    default:
      return (
        <span className="flex shrink-0 items-center justify-center h-[13px] w-[13px] rounded-full border-2 border-muted-foreground" />
      );
  }
}
