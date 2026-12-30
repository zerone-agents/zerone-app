'use client';

import { useCallback, useMemo, useState } from 'react';
import type { CronTask } from '@/types';

export type CronView = 'list' | 'history';

interface ScopedTask {
  task: CronTask;
  token: object;
}

interface ScopedAlert {
  message: string;
  token: object;
}

/**
 * Keeps Cron navigation/detail state scoped to the current trusted account.
 * Every context-key change creates a fresh token (including switching A->B->A),
 * so selections from an earlier context close immediately and never refill.
 */
export function useCronDetailState(
  tasks: CronTask[],
  accountContextKey: string,
) {
  const contextToken = useMemo(() => ({ contextKey: accountContextKey }), [accountContextKey]);
  const [view, setView] = useState<CronView>('list');
  const [selected, setSelected] = useState<ScopedTask | null>(null);
  const [editing, setEditing] = useState<ScopedTask | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [alert, setAlert] = useState<ScopedAlert | null>(null);

  const setSelectedTask = useCallback((task: CronTask | null) => {
    setSelected(task ? { task, token: contextToken } : null);
  }, [contextToken]);

  const setEditingTask = useCallback((task: CronTask | null) => {
    setEditing(task ? { task, token: contextToken } : null);
  }, [contextToken]);

  const setAlertMessage = useCallback((message: string | null) => {
    setAlert(message === null ? null : { message, token: contextToken });
  }, [contextToken]);

  const selectedTask = selected && selected.token === contextToken
    ? tasks.find((task) => task.id === selected.task.id) ?? null
    : null;
  // Keep the task snapshot captured when editing opened. Same-account list
  // refreshes must not reset an unsaved draft; only close if the task vanished.
  const editingTask = editing && editing.token === contextToken
    ? (tasks.some((task) => task.id === editing.task.id) ? editing.task : null)
    : null;

  return {
    view: view === 'history' && selectedTask ? 'history' : 'list',
    selectedTask,
    editingTask,
    editDialogOpen: editDialogOpen && editingTask !== null,
    alertMessage: alert && alert.token === contextToken ? alert.message : null,
    setView,
    setSelectedTask,
    setEditingTask,
    setEditDialogOpen,
    setAlertMessage,
  };
}
