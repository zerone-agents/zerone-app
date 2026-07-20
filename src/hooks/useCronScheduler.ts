'use client';

import { useEffect } from 'react';
import { cronClient } from '@/lib/cron-client';
import type { CronTask } from '@/types';

export function useCronScheduler(onFire: (task: CronTask) => void) {
  useEffect(() => {
    const unsubscribe = cronClient.onFire(onFire);
    return unsubscribe;
  }, [onFire]);
}
