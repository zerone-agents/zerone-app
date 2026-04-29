'use client';

import { useMemo } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { HRIcon, BusinessIcon } from './agent-catalog';

export interface QuickTask {
  id: string;
  agentId: string | null;
  title: string;
  description: string;
  prompt: string;
  icon: React.ComponentType<{ c: string }>;
  iconBg: string;
  iconColor: string;
}

export function useQuickTasks() {
  const { t } = useTranslation();

  const tasks = useMemo<QuickTask[]>(() => [
    {
      id: 'skill-market',
      agentId: null,
      title: t('quickTasks.skillMarket.title'),
      description: t('quickTasks.skillMarket.description'),
      prompt: t('quickTasks.skillMarket.prompt'),
      icon: BusinessIcon,
      iconBg: 'rgba(20, 184, 166, 0.1)',
      iconColor: '#14B8A6',
    },
    {
      id: 'weekly-report',
      agentId: null,
      title: t('quickTasks.weeklyReport.title'),
      description: t('quickTasks.weeklyReport.description'),
      prompt: t('quickTasks.weeklyReport.prompt'),
      icon: BusinessIcon,
      iconBg: 'rgba(20, 184, 166, 0.1)',
      iconColor: '#14B8A6',
    },
    {
      id: 'hr-recruitment',
      agentId: 'hr',
      title: t('quickTasks.hrRecruitment.title'),
      description: t('quickTasks.hrRecruitment.description'),
      prompt: t('quickTasks.hrRecruitment.prompt'),
      icon: HRIcon,
      iconBg: 'rgba(249, 115, 22, 0.1)',
      iconColor: '#F97316',
    },
  ], [t]);

  const getByAgent = (agentId: string | null) => {
    if (!agentId) return tasks.filter(task => task.agentId === null);
    return tasks.filter(task => task.agentId === agentId);
  };

  return { tasks, getByAgent };
}
