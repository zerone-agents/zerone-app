'use client';

import { useMemo } from 'react';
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
import { useCronDetailState } from '@/hooks/useCronDetailState';
import { useCronCreateDialog } from '@/hooks/useCronCreateDialog';
import { useTranslation } from '@/hooks/useTranslation';
import {
  cronClient,
  getCronClientErrorMessage,
} from '@/lib/cron-client';
import { useCronUnread } from '@/hooks/useCronUnread';
import { CronTaskList } from './CronTaskList';
import { CronEmptyState } from './CronEmptyState';
import { CronTaskHistory } from './CronTaskHistory';
import { CronTaskCreateDialog } from './CronTaskCreateDialog';
import { CronTaskEditDialog } from './CronTaskEditDialog';
import type { CreateCronTaskParams, CronTask } from '@/types';

function isUnownedLegacyTask(task: CronTask): boolean {
  return !task.ownerAccountId && !task.ownerSessionId;
}

export function CronPageContent() {
  const { t } = useTranslation();
  const {
    tasks,
    loading,
    loadError,
    loadFailure,
    load,
    retry,
    create,
    remove,
    fireNow,
    toggle,
    accountContextKey,
    isTrustedAccount,
    createReady,
    createBlockedReason,
  } = useCronTasks();
  const { taskIds: unreadTaskIds } = useCronUnread();
  const createDialog = useCronCreateDialog(accountContextKey);
  const createDialogOpen = createDialog.open;
  const {
    view,
    selectedTask,
    editingTask,
    editDialogOpen,
    alertMessage,
    setView,
    setSelectedTask,
    setEditingTask,
    setEditDialogOpen,
    setAlertMessage,
  } = useCronDetailState(tasks, accountContextKey);

  const sharedLegacyTasks = useMemo(
    () => (isTrustedAccount ? tasks.filter(isUnownedLegacyTask) : []),
    [isTrustedAccount, tasks],
  );
  const currentAccountTasks = useMemo(
    () => (isTrustedAccount ? tasks.filter((task) => !isUnownedLegacyTask(task)) : tasks),
    [isTrustedAccount, tasks],
  );

  const handleDelete = async (id: string) => {
    await remove(id);
  };

  const handleCreateClick = () => {
    createDialog.onOpenChange(true);
  };

  const handleCreateOpenChange = (open: boolean) => {
    createDialog.onOpenChange(open);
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

  const handleEditSubmit = async (id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; model?: string; modelSelectionId?: string; providerId?: string }) => {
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
      if (result && !result.success) {
        setAlertMessage(t('cron.errorRequestFailed'));
      }
    } catch (err) {
      setAlertMessage(getCronClientErrorMessage(err, t));
    }
  };

  const createDisabledReason = createReady
    ? null
    : t(createBlockedReason === 'signed-out'
      ? 'cron.createSignedOutHint'
      : 'cron.createSyncPendingHint');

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


      <div className="flex flex-1 flex-col overflow-y-auto min-h-0">
        {loadFailure === 'request' && tasks.length > 0 && (
          <div role="alert" className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
            <span>{t('cron.refreshFailed')}</span>
            <Button variant="outline" size="sm" onClick={retry}>{t('cron.retry')}</Button>
          </div>
        )}
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
            <SpinnerGap size={16} className="animate-spin" />
            <p className="text-sm">{t('common.loading')}</p>
          </div>
        ) : loadError && tasks.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center py-12 text-center text-muted-foreground">
            <p className="text-sm font-medium text-foreground">{t('cron.loadFailedTitle')}</p>
            <p className="text-xs mt-1 max-w-[240px]">{t(loadFailure === 'account' ? 'cron.accountMismatchHint' : 'cron.loadFailedHint')}</p>
            <Button variant="outline" size="sm" className="mt-4" onClick={retry}>
              {t('cron.retry')}
            </Button>
          </div>
        ) : view === 'history' && selectedTask ? (
          <CronTaskHistory task={selectedTask} onBack={handleHistoryBack} />
        ) : tasks.length === 0 ? (
          <CronEmptyState onCreateClick={handleCreateClick} />
        ) : (
          <div className="space-y-5">
            {currentAccountTasks.length > 0 && (
              <CronTaskList tasks={currentAccountTasks} unreadTaskIds={unreadTaskIds} onDelete={handleDelete} onViewHistory={handleViewHistory} onEdit={handleEdit} onFireNow={handleFireNow} onToggle={toggle} />
            )}
            {sharedLegacyTasks.length > 0 && (
              <section className="space-y-2">
                <div>
                  <h4 className="text-sm font-medium">{t('cron.sharedLegacyTitle')}</h4>
                  <p className="text-xs text-muted-foreground">{t('cron.sharedLegacyHint')}</p>
                </div>
                <CronTaskList tasks={sharedLegacyTasks} unreadTaskIds={unreadTaskIds} onDelete={handleDelete} onViewHistory={handleViewHistory} onEdit={handleEdit} onFireNow={handleFireNow} onToggle={toggle} />
              </section>
            )}
          </div>
        )}
      </div>

      <CronTaskCreateDialog
        key={accountContextKey}
        open={createDialogOpen}
        onOpenChange={handleCreateOpenChange}
        onSubmit={handleCreateSubmit}
        submitDisabled={!createReady}
        disabledReason={createDisabledReason}
        accountContextKey={accountContextKey}
      />

      <CronTaskEditDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        task={editingTask}
        accountContextKey={accountContextKey}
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
