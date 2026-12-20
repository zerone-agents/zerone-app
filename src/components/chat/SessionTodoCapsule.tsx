'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSessionTodos } from '@/hooks/useSessionTodos';
import { useTodoCapsulePreference } from '@/hooks/useTodoCapsulePreference';
import { useTranslation } from '@/hooks/useTranslation';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { useConversationVisibility } from './conversation-visibility';
import { TodoTaskList } from './TodoTaskList';

const HOVER_DELAY_MS = 200;

export function SessionTodoCapsule({ sessionId, hidden = false }: { sessionId: string; hidden?: boolean }) {
  const { t } = useTranslation();
  const showTodoCapsule = useTodoCapsulePreference();
  const tasks = useSessionTodos(sessionId, showTodoCapsule);
  const { present, interactive } = useConversationVisibility();
  const capsulePresent = present && !hidden;
  const portalAvailable = interactive && !hidden;
  const capsuleAvailable = capsulePresent && showTodoCapsule && tasks.length > 0;
  const [open, setOpen] = useState(false);
  const openedByHover = useRef(false);
  const closedByHover = useRef(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect -- close portal state before paint when CUI becomes non-interactive */
  useLayoutEffect(() => {
    if (capsuleAvailable && portalAvailable) return;
    setOpen(false);
    openedByHover.current = false;
    closedByHover.current = false;
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  }, [capsuleAvailable, portalAvailable]);
  /* eslint-enable react-hooks/set-state-in-effect */

  if (!capsuleAvailable) return null;

  const completed = tasks.filter((task) => task.status === 'completed').length;
  const progressLabel = completed === tasks.length
    ? t('todos.finished')
    : t('todos.inProcess');

  const handleMouseEnter = () => {
    if (!interactive) return;
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
    openTimer.current = setTimeout(() => {
      openTimer.current = null;
      openedByHover.current = true;
      closedByHover.current = false;
      setOpen(true);
    }, HOVER_DELAY_MS);
  };
  const handleMouseLeave = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = null;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      closedByHover.current = true;
      setOpen(false);
    }, HOVER_DELAY_MS);
  };
  const handleOpenChange = (nextOpen: boolean) => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
    openedByHover.current = false;
    closedByHover.current = false;
    setOpen(nextOpen && portalAvailable);
  };

  return (
    <Popover open={open && portalAvailable} onOpenChange={handleOpenChange}>
      <div data-todo-capsule className="relative z-40 h-9 shrink-0">
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-label={t('todos.title')}
            className="absolute bottom-1 left-1/2 h-auto min-h-0 -translate-x-1/2 cursor-default select-none rounded-full border border-border/40 bg-background px-2.5 py-1 font-mono text-[13px] font-normal text-primary/80 shadow-sm hover:bg-muted"
            onClick={() => {
              openedByHover.current = false;
              closedByHover.current = false;
            }}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
          >
            {progressLabel} {completed} / {tasks.length}
          </Button>
        </PopoverTrigger>
        {portalAvailable && (
          <PopoverContent
            side="top"
            align="center"
            sideOffset={4}
            aria-label={t('todos.title')}
            className="w-[360px] max-w-[calc(100vw-16px)] p-1"
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            onOpenAutoFocus={(event) => {
              if (openedByHover.current) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              if (closedByHover.current) event.preventDefault();
              openedByHover.current = false;
              closedByHover.current = false;
            }}
          >
            <TodoTaskList tasks={tasks} />
          </PopoverContent>
        )}
      </div>
    </Popover>
  );
}
