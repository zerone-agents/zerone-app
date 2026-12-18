'use client';

import { useEffect, useRef, useState } from 'react';
import { useSessionTodos } from '@/hooks/useSessionTodos';
import { useTodoCapsulePreference } from '@/hooks/useTodoCapsulePreference';
import { useTranslation } from '@/hooks/useTranslation';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { TodoTaskList } from './TodoTaskList';

const HOVER_DELAY_MS = 200;

export function SessionTodoCapsule({ sessionId, hidden = false }: { sessionId: string; hidden?: boolean }) {
  const { t } = useTranslation();
  const showTodoCapsule = useTodoCapsulePreference();
  const tasks = useSessionTodos(sessionId, showTodoCapsule);
  const [open, setOpen] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  if (hidden || !showTodoCapsule || tasks.length === 0) return null;

  const completed = tasks.filter((task) => task.status === 'completed').length;
  const progressLabel = completed === tasks.length
    ? t('todos.finished')
    : t('todos.inProcess');

  const handleMouseEnter = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = setTimeout(() => setOpen(true), HOVER_DELAY_MS);
  };
  const handleMouseLeave = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = null;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), HOVER_DELAY_MS);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="relative z-40 h-9 shrink-0">
        <PopoverAnchor asChild>
          <div
            className="absolute bottom-1 left-1/2 -translate-x-1/2"
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
          >
            <div className="cursor-default select-none rounded-full border border-border/40 bg-background px-2.5 py-1 font-mono text-[13px] text-primary/80 shadow-sm hover:bg-muted">
              {progressLabel} {completed} / {tasks.length}
            </div>
          </div>
        </PopoverAnchor>
        <PopoverContent
          side="top"
          align="center"
          sideOffset={4}
          className="w-[360px] max-w-[calc(100vw-16px)] p-1"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <TodoTaskList tasks={tasks} />
        </PopoverContent>
      </div>
    </Popover>
  );
}
