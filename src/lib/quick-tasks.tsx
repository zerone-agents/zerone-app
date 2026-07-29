'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import type { Icon } from '@/components/ui/icon';
import { getAgentVisualBranding } from '@/lib/agent-branding';
import { getCachedAgent } from '@/lib/remote-agents';
import { syncScenesRemotely } from '@/lib/scenes-catalog-client';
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
  icon: Icon;
  iconBg: string;
  iconColor: string;
}

interface CachedScene {
  id: string;
  title: string;
  titleEn: string;
  prompt: string;
  promptEn: string;
  agent: string;
  enabled: boolean;
}

function resolveLocalizedName(name: LocalizedName | undefined, locale: string, fallback: string): string {
  if (!name) return fallback;
  const record = name as unknown as Record<string, string>;
  return record[locale] ?? record.zh ?? record.en ?? fallback;
}

export function useQuickTasks(activeAgentIds?: Set<string>) {
  const { t, locale } = useTranslation();
  const [allMapped, setAllMapped] = useState<QuickTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [shuffleKey, setShuffleKey] = useState(0);

  const eligible = useMemo(() => {
    if (!activeAgentIds) return allMapped;
    return allMapped.filter(t => !t.agentId || activeAgentIds.has(t.agentId));
  }, [allMapped, activeAgentIds]);

  const tasks = useMemo(() => {
    if (eligible.length === 0) return [] as QuickTask[];
    const shuffled = [...eligible];
    let s = shuffleKey;
    for (let i = shuffled.length - 1; i > 0; i--) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const j = s % (i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(0, DISPLAY_COUNT);
  }, [eligible, shuffleKey]);

  const mapScenes = useCallback((scenes: CachedScene[]): QuickTask[] => {
    const isEn = locale === 'en';
    return scenes
      .filter((s) => s.enabled)
      .map((scene) => {
        const agentId = scene.agent || null;
        const agent = agentId ? getCachedAgent(agentId) : null;
        const branding = getAgentVisualBranding(agentId ?? '', agent?.config);
        return {
          id: scene.id,
          agentId,
          agentName: resolveLocalizedName(agent?.config.title, locale, agentId ?? t('agentSelector.default')),
          title: (isEn && scene.titleEn) ? scene.titleEn : scene.title,
          description: (isEn && scene.promptEn) ? scene.promptEn : scene.prompt,
          prompt: (isEn && scene.promptEn) ? scene.promptEn : scene.prompt,
          iconUrl: undefined,
          icon: branding.icon,
          iconBg: branding.bg,
          iconColor: branding.color,
        };
      });
  }, [t, locale]);

  useEffect(() => {
    let cancelled = false;

    async function loadCachedScenes() {
      try {
        const res = await fetch('/api/scenes');
        if (!res.ok) {
          return;
        }
        const data = await res.json() as { scenes?: CachedScene[] };
        if (cancelled) return;
        if (Array.isArray(data.scenes)) {
          setAllMapped(mapScenes(data.scenes));
        }
      } catch {
        // Silently leave tasks empty
      }
    }

    async function loadScenes() {
      // Render the local cache first so a slow or failed remote sync cannot hide cards.
      await loadCachedScenes();
      if (!cancelled) setLoading(false);

      // Only replace the cache after a successful, non-empty remote sync.
      if (await syncScenesRemotely()) {
        await loadCachedScenes();
      }
    }

    void loadScenes();
    return () => { cancelled = true; };
  }, [mapScenes]);

  const refresh = useCallback(() => {
    setShuffleKey(s => s + 1);
  }, []);

  const getByAgent = useCallback((agentId: string | null) => {
    if (!agentId) return tasks.filter(task => task.agentId === null);
    return tasks.filter(task => task.agentId === agentId);
  }, [tasks]);

  return { tasks, loading, refresh, getByAgent };
}
