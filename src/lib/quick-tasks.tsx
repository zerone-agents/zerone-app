'use client';

import { useState, useEffect } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import type { Icon } from '@/components/ui/icon';
import { getAgentBranding } from '@/lib/agent-branding';
import { getCachedAgent } from '@/lib/remote-agents';
import type { LocalizedName } from '@/types';

const DISPLAY_COUNT = 3;

export interface QuickTask {
  id: string;
  agentId: string | null;
  agentName: string;
  title: string;
  description: string;
  prompt: string;
  iconUrl?: string;
  icon: React.ComponentType<{ c: string }>;
  iconBg: string;
  iconColor: string;
}

function pickRandom<T>(arr: T[], count: number): T[] {
  const shuffled = [...arr];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, count);
}

function resolveLocalizedName(name: LocalizedName | undefined, locale: string, fallback: string): string {
  if (!name) return fallback;
  const record = name as unknown as Record<string, string>;
  return record[locale] ?? record.zh ?? record.en ?? fallback;
}

export function useQuickTasks() {
  const { t, locale } = useTranslation();
  const [tasks, setTasks] = useState<QuickTask[]>([]);
  const [loading, setLoading] = useState(true);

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
            const agentId = (scene.agent as string) || null;
            const agent = agentId ? getCachedAgent(agentId) : null;
            const branding = getAgentBranding(agentId ?? '');
            return {
              id: String(scene.id ?? ''),
              agentId,
              agentName: resolveLocalizedName(agent?.config.title, locale, agentId ?? t('chat.yiAssistant')),
              title: String(scene.title ?? ''),
              description: String(scene.prompt ?? ''),
              prompt: String(scene.prompt ?? ''),
              iconUrl: agent?.config.icon || undefined,
              icon: branding.icon,
              iconBg: branding.bg,
              iconColor: branding.color,
            };
          });

        if (!cancelled && mapped.length > 0) {
          setTasks(pickRandom(mapped, DISPLAY_COUNT));
        }
      } catch {
        // Silently leave tasks empty
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    fetchScenes();
    return () => { cancelled = true; };
  }, [t, locale]);

  const getByAgent = (agentId: string | null) => {
    if (!agentId) return tasks.filter(task => task.agentId === null);
    return tasks.filter(task => task.agentId === agentId);
  };

  return { tasks, loading, getByAgent };
}
