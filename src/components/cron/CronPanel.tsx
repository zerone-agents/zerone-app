'use client';

import { useState } from 'react';
import { ArrowClockwise, Plus, X } from '@/components/ui/icon';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { useCronTasks } from '@/hooks/useCronTasks';
import { useTranslation } from '@/hooks/useTranslation';
import { CronTaskList } from './CronTaskList';
import { CronEmptyState } from './CronEmptyState';
import { CronTaskCreate } from './CronTaskCreate';
import { CronTaskHistory } from './CronTaskHistory';
import type { CreateCronTaskParams, CronTask } from '@/types';

type CronView = 'list' | 'create' | 'history';

interface CronPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CronPanel({ open, onOpenChange }: CronPanelProps) {
  const { t } = useTranslation();
  const { tasks, loading, load, remove, create } = useCronTasks(open);
  const [view, setView] = useState<CronView>('list');
  const [selectedTask, setSelectedTask] = useState<CronTask | null>(null);

  const handleDelete = async (id: string) => {
    await remove(id);
  };

  const handleCreateClick = () => {
    setView('create');
  };

  const handleCreateBack = () => {
    setView('list');
  };

  const handleCreateSubmit = async (params: CreateCronTaskParams) => {
    await create(params);
    setView('list');
  };

  const handleViewHistory = (taskId: string) => {
    const task = tasks.find(t => t.id === taskId);
    if (task) {
      setSelectedTask(task);
      setView('history');
    }
  };

  const handleHistoryBack = () => {
    setSelectedTask(null);
    setView('list');
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} className="w-[360px] sm:max-w-[360px] p-0">
        <SheetHeader className="flex flex-row items-center justify-between border-b px-4 py-3">
          <SheetTitle className="text-sm">
            {view === 'create' ? t('cron.createTitle')
              : view === 'history' ? t('cron.historyTitle')
              : t('cron.panelTitle')}
          </SheetTitle>
          <div className="flex items-center gap-1">
            {view === 'list' && (
              <>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={load}
                >
                  <ArrowClockwise size={16} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={handleCreateClick}
                >
                  <Plus size={16} />
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onOpenChange(false)}
            >
              <X size={16} />
            </Button>
          </div>
        </SheetHeader>

        <div className="flex flex-1 flex-col overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
              {t('common.loading')}
            </div>
          ) : view === 'create' ? (
            <div className="flex flex-col gap-3 px-4 py-3">
              <Button
                variant="ghost"
                size="sm"
                className="self-start text-xs text-muted-foreground"
                onClick={handleCreateBack}
              >
                {t('cron.backToList')}
              </Button>
              <CronTaskCreate
                onSubmit={handleCreateSubmit}
                onCancel={handleCreateBack}
              />
            </div>
          ) : view === 'history' && selectedTask ? (
            <CronTaskHistory task={selectedTask} onBack={handleHistoryBack} />
          ) : tasks.length === 0 ? (
            <CronEmptyState onCreateClick={handleCreateClick} />
          ) : (
            <CronTaskList tasks={tasks} onDelete={handleDelete} onViewHistory={handleViewHistory} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
