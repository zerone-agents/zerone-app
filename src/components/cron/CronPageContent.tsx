'use client';

import { useState } from 'react';
import { ArrowClockwise, Plus, SpinnerGap } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
} from '@/components/ui/alert-dialog';
import { useCronTasks } from '@/hooks/useCronTasks';
import { useTranslation } from '@/hooks/useTranslation';
import { CronTaskList } from './CronTaskList';
import { CronEmptyState } from './CronEmptyState';
import { CronTaskCreate } from './CronTaskCreate';
import { CronTaskHistory } from './CronTaskHistory';
import type { CreateCronTaskParams, CronTask } from '@/types';

type CronView = 'list' | 'create' | 'history';

export function CronPageContent() {
  const { t } = useTranslation();
  const { tasks, loading, load, remove, create, fireNow, toggle } = useCronTasks();
  const [view, setView] = useState<CronView>('list');
  const [selectedTask, setSelectedTask] = useState<CronTask | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);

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

  const handleFireNow = async (id: string) => {
    try {
      const result = await fireNow(id);
      if (result && !result.success && result.message) {
        setAlertMessage(result.message);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setAlertMessage(message);
    }
  };

  return (
    <div className="flex flex-1 flex-col min-h-0">
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-lg font-semibold">
              {view === 'create' ? t('cron.createTitle')
                : view === 'history' ? t('cron.historyTitle')
                : t('cron.panelTitle')}
            </h3>
            {view === 'list' && tasks.length > 0 && (
              <span className="text-sm text-muted-foreground">
                ({tasks.length})
              </span>
            )}
          </div>
          {view === 'list' && (
            <p className="text-sm text-muted-foreground mt-0.5">
              {t('cron.panelDesc')}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {view === 'list' && (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 text-xs"
                onClick={load}
              >
                <ArrowClockwise size={14} />
              </Button>
              <Button size="sm" className="gap-1" onClick={handleCreateClick}>
                <Plus size={14} />
                {t('cron.createTask')}
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col overflow-y-auto min-h-0">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
            <SpinnerGap size={16} className="animate-spin" />
            <p className="text-sm">{t('common.loading')}</p>
          </div>
        ) : view === 'create' ? (
          <div className="flex flex-col gap-3">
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
          <CronTaskList tasks={tasks} onDelete={handleDelete} onViewHistory={handleViewHistory} onFireNow={handleFireNow} onToggle={toggle} />
        )}
      </div>

      <AlertDialog open={alertMessage !== null} onOpenChange={(open) => { if (!open) setAlertMessage(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('cron.taskDisabledTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{alertMessage || ''}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>{t('cron.confirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
