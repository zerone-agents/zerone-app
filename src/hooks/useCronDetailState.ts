'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CronTask } from '@/types';

export type CronView = 'list' | 'history';

interface ScopedTask {
  task: CronTask;
  token: object;
}

interface ScopedEditing {
  task: CronTask;
  token: object;
  dialogOpen: boolean;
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
  const [editing, setEditing] = useState<ScopedEditing | null>(null);
  const [alert, setAlert] = useState<ScopedAlert | null>(null);

  const setSelectedTask = useCallback((task: CronTask | null) => {
    setSelected(task ? { task, token: contextToken } : null);
  }, [contextToken]);

  const setEditingTask = useCallback((task: CronTask | null) => {
    setEditing(task ? { task, token: contextToken, dialogOpen: false } : null);
  }, [contextToken]);

  const setEditDialogOpen = useCallback((open: boolean) => {
    setEditing((prev) => {
      if (!prev || prev.token !== contextToken) return prev;
      if (prev.dialogOpen === open) return prev;
      return { ...prev, dialogOpen: open };
    });
  }, [contextToken]);

  const setAlertMessage = useCallback((message: string | null) => {
    setAlert(message === null ? null : { message, token: contextToken });
  }, [contextToken]);

  useEffect(() => {
    if (!editing) return;
    const stillExists = editing.token === contextToken
      && tasks.some((task) => task.id === editing.task.id);
    if (stillExists) return;

    // Once a task has been confirmed missing (or its account context is gone),
    // clear this snapshot. A same-ID task reappearing later must never auto-reopen
    // the old snapshot or draft; the user has to click Edit again.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setEditing((prev) => (prev === editing ? null : prev));
    });
    return () => {
      cancelled = true;
    };
  }, [editing, tasks, contextToken]);

  const selectedTask = selected && selected.token === contextToken
    ? tasks.find((task) => task.id === selected.task.id) ?? null
    : null;
  // Keep the task snapshot captured when editing opened. Same-account list
  // refreshes must not reset an unsaved draft; only close if the task vanished.
  const editingValid = Boolean(
    editing
    && editing.token === contextToken
    && tasks.some((task) => task.id === editing.task.id),
  );
  const editingTask = editingValid && editing ? editing.task : null;

  return {
    view: view === 'history' && selectedTask ? 'history' : 'list',
    selectedTask,
    editingTask,
    editDialogOpen: Boolean(editingValid && editing?.dialogOpen),
    alertMessage: alert && alert.token === contextToken ? alert.message : null,
    setView,
    setSelectedTask,
    setEditingTask,
    setEditDialogOpen,
    setAlertMessage,
  };
}
