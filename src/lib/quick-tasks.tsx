'use client';

import { useMemo } from 'react';
import { useTranslation } from '@/hooks/useTranslation';

const sl = {
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function HRIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="9" cy="7" r="3" stroke={c} strokeWidth="1.5" />
      <path d="M3 21v-2a4 4 0 014-4h4a4 4 0 014 4v2" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M16 3.13a4 4 0 010 7.75" stroke={c} strokeWidth="1.5" {...sl} />
      <path d="M21 21v-2a4 4 0 00-3-3.87" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

function BusinessIcon({ c }: { c: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M18 20V10M12 20V4M6 20v-6" stroke={c} strokeWidth="1.5" {...sl} />
    </svg>
  );
}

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
