'use client';

import { useEffect, useRef, useState } from 'react';
import { useSessionTodos } from '@/hooks/useSessionTodos';
import { useTodoCapsulePreference } from '@/hooks/useTodoCapsulePreference';
import { useTranslation } from '@/hooks/useTranslation';
import { TodoTaskList } from './TodoTaskList';

const HOVER_DELAY_MS = 200;

export function SessionTodoCapsule({ sessionId, hidden = false }: { sessionId: string; hidden?: boolean }) {
  const { t } = useTranslation();
  const showTodoCapsule = useTodoCapsulePreference();
  const tasks = useSessionTodos(sessionId, showTodoCapsule);
  const [open, setOpen] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (openTimer.current) clearTimeout(openTimer.current);
  }, []);

  if (hidden || !showTodoCapsule || tasks.length === 0) return null;

  const completed = tasks.filter((task) => task.status === 'completed').length;
  const progressLabel = completed === tasks.length
    ? t('todos.finished')
    : t('todos.inProcess');

  const handleMouseEnter = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => setOpen(true), HOVER_DELAY_MS);
  };
  const handleMouseLeave = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = null;
    setOpen(false);
  };

  return (
    <div className="relative z-40 h-9 shrink-0">
      <div
        className="absolute bottom-1 left-1/2 -translate-x-1/2"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        {open && (
          <div className="absolute bottom-full left-1/2 w-[360px] max-w-[calc(100vw-16px)] -translate-x-1/2 pb-1">
            <div className="rounded-md border border-border/40 bg-background p-1 shadow-lg">
              <TodoTaskList tasks={tasks} />
            </div>
          </div>
        )}
        <div className="cursor-default select-none rounded-full border border-border/40 bg-background px-2.5 py-1 font-mono text-[13px] text-primary/80 shadow-sm hover:bg-muted">
          {progressLabel} {completed} / {tasks.length}
        </div>
      </div>
    </div>
  );
}
