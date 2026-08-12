'use client';

import { useSyncExternalStore } from 'react';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { CaretDown } from '@/components/ui/icon';
import { usePanel } from '@/hooks/usePanel';
import { useTranslation } from '@/hooks/useTranslation';
import { useSessionTodos } from '@/hooks/useSessionTodos';
import { useTodoCapsulePreference } from '@/hooks/useTodoCapsulePreference';
import { cn } from '@/lib/utils';
import { TodoTaskList } from './TodoTaskList';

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
  const showTodoCapsule = useTodoCapsulePreference();
  const tasks = useSessionTodos(sessionId, !showTodoCapsule);
  const collapsed = useSyncExternalStore(subscribeCollapse, getCollapsedSnapshot, getCollapsedServerSnapshot);

  const handleOpenChange = (open: boolean) => {
    setCollapsed(!open);
  };

  if (showTodoCapsule || tasks.length === 0) return null;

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
        <TodoTaskList tasks={tasks} />
      </CollapsibleContent>
    </Collapsible>
  );
}
