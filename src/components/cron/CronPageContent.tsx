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
import { cronClient } from '@/lib/cron-client';
import { useCronUnread } from '@/hooks/useCronUnread';
import { CronTaskList } from './CronTaskList';
import { CronEmptyState } from './CronEmptyState';
import { CronTaskHistory } from './CronTaskHistory';
import { CronTaskCreateDialog } from './CronTaskCreateDialog';
import { CronTaskEditDialog } from './CronTaskEditDialog';
import { BackgroundActivityWarning } from '@/components/settings/BackgroundActivityWarning';
import type { CronTask, CreateCronTaskParams } from '@/types';

type CronView = 'list' | 'history';

export function CronPageContent() {
  const { t } = useTranslation();
  const { tasks, loading, load, create, remove, fireNow, toggle } = useCronTasks();
  const { taskIds: unreadTaskIds } = useCronUnread();
  const [view, setView] = useState<CronView>('list');
  const [selectedTask, setSelectedTask] = useState<CronTask | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<CronTask | null>(null);

  const handleDelete = async (id: string) => {
    await remove(id);
  };

  const handleCreateClick = () => {
    setCreateDialogOpen(true);
  };

  const handleCreateSubmit = async (params: CreateCronTaskParams) => {
    await create(params);
  };

  const handleViewHistory = (taskId: string) => {
    const task = tasks.find(t => t.id === taskId);
    if (task) {
      setSelectedTask(task);
      setView('history');
    }
  };

  const handleEdit = (taskId: string) => {
    const task = tasks.find(t => t.id === taskId);
    if (task) {
      setEditingTask(task);
      setEditDialogOpen(true);
    }
  };

  const handleEditSubmit = async (id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; recurring?: boolean }) => {
    await cronClient.update(id, updates);
    await load();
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
              {view === 'history' ? t('cron.historyTitle') : t('cron.panelTitle')}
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

      <BackgroundActivityWarning messageKey="cron" className="mb-4" />

      <div className="flex flex-1 flex-col overflow-y-auto min-h-0">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
            <SpinnerGap size={16} className="animate-spin" />
            <p className="text-sm">{t('common.loading')}</p>
          </div>
        ) : view === 'history' && selectedTask ? (
          <CronTaskHistory task={selectedTask} onBack={handleHistoryBack} />
        ) : tasks.length === 0 ? (
          <CronEmptyState onCreateClick={handleCreateClick} />
        ) : (
          <CronTaskList tasks={tasks} unreadTaskIds={unreadTaskIds} onDelete={handleDelete} onViewHistory={handleViewHistory} onEdit={handleEdit} onFireNow={handleFireNow} onToggle={toggle} />
        )}
      </div>

      <CronTaskCreateDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onSubmit={handleCreateSubmit}
      />

      <CronTaskEditDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        task={editingTask}
        onSubmit={handleEditSubmit}
      />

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
