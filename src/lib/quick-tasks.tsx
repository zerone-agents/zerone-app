'use client';

import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import type { Icon } from '@/components/ui/icon';
import { getAgentBranding } from '@/lib/agent-branding';
import { getCachedAgent, getCachedAgentByBackendId } from '@/lib/remote-agents';

const DISPLAY_COUNT = 3;

export interface QuickTask {
  id: string;
  agentId: string | null;
  agentName: string;
  title: string;
  description: string;
  prompt: string;
  icon: Icon;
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

// Reverse: local string ID → numeric backend agentId
const REVERSE_AGENT_ID_MAP: Record<string, number> = Object.fromEntries(
  Object.entries(AGENT_ID_MAP)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => [v!, Number(k)]),
);

export function getBackendIdForAgent(agentName: string): number | undefined {
  return REVERSE_AGENT_ID_MAP[agentName];
}

function mapAgentId(raw: unknown): string | null {
  if (raw == null || raw === 0) return null;
  const num = typeof raw === 'string' ? parseInt(raw, 10) : raw;
  if (typeof num !== 'number' || Number.isNaN(num)) return null;
  return AGENT_ID_MAP[num] ?? null;
}

function pickRandom<T>(arr: T[], count: number): T[] {
  const shuffled = [...arr];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, count);
}

export function useQuickTasks() {
  const { t, locale } = useTranslation();
  const [tasks, setTasks] = useState<QuickTask[]>([]);
  const [loading, setLoading] = useState(true);

  const resolveAgentName = useCallback(
    (agentId: string | null): string => {
      if (!agentId) return t('chat.yiAssistant');
      const agent = getCachedAgent(agentId)
        ?? getCachedAgentByBackendId(REVERSE_AGENT_ID_MAP[agentId] ?? -1);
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
  }, [resolveAgentName]);

  const getByAgent = (agentId: string | null) => {
    if (!agentId) return tasks.filter(task => task.agentId === null);
    return tasks.filter(task => task.agentId === agentId);
  };

  return { tasks, loading, getByAgent };
}
