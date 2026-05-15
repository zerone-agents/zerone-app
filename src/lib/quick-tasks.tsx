'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { getAgentBranding } from '@/lib/agent-branding';
import { getCachedAgent } from '@/lib/remote-agents';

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
  agentName: string;
  title: string;
  description: string;
  prompt: string;
  icon: React.ComponentType<{ c: string }>;
  iconBg: string;
  iconColor: string;
}

// ── Numeric agentId → local string ID mapping ──
const AGENT_ID_MAP: Record<number, string | null> = {
  1: 'general',
  2: 'bid',
  3: 'legal',
  4: 'policy',
  5: 'hr',
  6: 'finance',
  7: 'business',
};

function mapAgentId(raw: unknown): string | null {
  if (raw == null || raw === 0) return null;
  const num = typeof raw === 'string' ? parseInt(raw, 10) : raw;
  if (typeof num !== 'number' || Number.isNaN(num)) return null;
  return AGENT_ID_MAP[num] ?? null;
}

function buildFallbackTasks(t: (key: string) => string): QuickTask[] {
  return [
    {
      id: 'skill-market',
      agentId: null,
      agentName: t('chat.yiAssistant'),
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
      agentName: t('chat.yiAssistant'),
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
      agentName: t('agents.hr.title'),
      title: t('quickTasks.hrRecruitment.title'),
      description: t('quickTasks.hrRecruitment.description'),
      prompt: t('quickTasks.hrRecruitment.prompt'),
      icon: HRIcon,
      iconBg: 'rgba(249, 115, 22, 0.1)',
      iconColor: '#F97316',
    },
  ];
}

export function useQuickTasks() {
  const { t, locale } = useTranslation();
  const [cloudTasks, setCloudTasks] = useState<QuickTask[] | null>(null);
  const [loading, setLoading] = useState(true);

  const fallbackTasks = useMemo(() => buildFallbackTasks((key) => t(key as Parameters<typeof t>[0])), [t]);

  const resolveAgentName = useCallback(
    (agentId: string | null): string => {
      if (!agentId) return t('chat.yiAssistant');
      const agent = getCachedAgent(agentId);
      if (agent?.config.title) {
        const titles = agent.config.title as unknown as Record<string, string>;
        return titles[locale] ?? titles.zh ?? titles.en ?? agentId;
      }
      return t('chat.yiAssistant');
    },
    [t, locale],
  );

  useEffect(() => {
    let cancelled = false;

    async function fetchScenes() {
      try {
        const token = await window.electronAPI?.auth?.getAccessToken();
        if (!token) {
          if (!cancelled) setLoading(false);
          return;
        }

        const res = await fetch('/api/scenes', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          if (!cancelled) setLoading(false);
          return;
        }

        const json = await res.json() as Record<string, unknown>;
        const scenes = json.data as Record<string, unknown>[] | undefined;
        if (!Array.isArray(scenes) || cancelled) {
          if (!cancelled) setLoading(false);
          return;
        }

        const mapped: QuickTask[] = scenes
          .filter((s) => s.enabled !== false)
          .map((scene) => {
            const mappedId = mapAgentId(scene.agentId);
            const branding = getAgentBranding(mappedId ?? '');
            return {
              id: String(scene.name ?? scene.id ?? ''),
              agentId: mappedId,
              agentName: resolveAgentName(mappedId),
              title: String(scene.title ?? ''),
              description: String(scene.prompt ?? ''),
              prompt: String(scene.prompt ?? ''),
              icon: branding.icon,
              iconBg: branding.bg,
              iconColor: branding.color,
            };
          });

        if (!cancelled && mapped.length > 0) {
          setCloudTasks(mapped);
        }
      } catch {
        // Silently fall back to hardcoded tasks
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    fetchScenes();
    return () => { cancelled = true; };
  }, [resolveAgentName]);

  const tasks = cloudTasks ?? fallbackTasks;

  const getByAgent = (agentId: string | null) => {
    if (!agentId) return tasks.filter(task => task.agentId === null);
    return tasks.filter(task => task.agentId === agentId);
  };

  return { tasks, loading, getByAgent };
}
