'use client';

import { useCallback, useEffect, useState } from 'react';
import { cronClient } from '@/lib/cron-client';

export function useCronUnread() {
  const [taskIds, setTaskIds] = useState<Set<string>>(new Set());
  const reload = useCallback(async () => {
    const response = await fetch('/api/cron/executions?unread=true');
    if (!response.ok) return;
    const data = await response.json() as { taskIds?: string[] };
    setTaskIds(new Set(data.taskIds ?? []));
  }, []);
  useEffect(() => {
    const initialReload = window.setTimeout(() => { void reload(); }, 0);
    const unsubscribe = cronClient.onExecutionUpdated(() => { void reload(); });
    const handleUnreadChanged = () => { void reload(); };
    window.addEventListener('cron-unread-changed', handleUnreadChanged);
    return () => {
      window.clearTimeout(initialReload);
      unsubscribe();
      window.removeEventListener('cron-unread-changed', handleUnreadChanged);
    };
  }, [reload]);
  return { taskIds, reload };
}
