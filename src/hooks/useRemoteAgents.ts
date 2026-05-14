'use client';

import { useState, useEffect, useCallback, startTransition } from 'react';
import type { RemoteAgent, LocalizedName } from '@/types';
import { refreshAgentsIfNeeded, getCachedAgent, getCachedAgents } from '@/lib/remote-agents';
import { useTranslation } from '@/hooks/useTranslation';

interface UseRemoteAgentsReturn {
  agents: RemoteAgent[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  getAgentById: (id: string) => RemoteAgent | undefined;
  /** Resolve a LocalizedName object using the current locale */
  resolveName: (name: LocalizedName) => string;
}

export function useRemoteAgents(): UseRemoteAgentsReturn {
  const { locale } = useTranslation();
  const [agents, setAgents] = useState<RemoteAgent[]>(getCachedAgents());
  const [loading, setLoading] = useState(getCachedAgents().length === 0);
  const [error, setError] = useState<string | null>(null);

  const doRefresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await refreshAgentsIfNeeded();
      if (result.agents) {
        startTransition(() => {
          setAgents(result.agents!);
        });
      } else {
        setError('无法获取智能体列表');
      }
    } catch {
      setError('获取智能体列表失败');
    } finally {
      startTransition(() => {
        setLoading(false);
      });
    }
  }, []);

  useEffect(() => {
    void doRefresh();
  }, [doRefresh]);

  const getAgentById = useCallback((id: string) => {
    return getCachedAgent(id);
  }, []);

  const resolveName = useCallback(
    (name?: LocalizedName | null) => {
      if (!name) return '';
      return name[locale as keyof LocalizedName] ?? name.zh ?? name.en ?? '';
    },
    [locale]
  );

  return { agents, loading, error, refresh: doRefresh, getAgentById, resolveName };
}
