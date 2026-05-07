'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  initializeRegistry,
  getAllAgentConfigs,
  isInitialized,
  onAgentsChanged,
  syncNow,
} from '@/lib/agent-registry';
import type { RemoteAgentConfig } from '@/types/agent-registry';

export interface UseAgentRegistryReturn {
  agents: RemoteAgentConfig[];
  isInitialized: boolean;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useAgentRegistry(): UseAgentRegistryReturn {
  const [agents, setAgents] = useState<RemoteAgentConfig[]>([]);
  const [initialized, setInitialized] = useState(isInitialized());
  const [loading, setLoading] = useState(!isInitialized());
  const [error, setError] = useState<string | null>(null);
  const [, setVersion] = useState(0);

  // Initialize on mount
  useEffect(() => {
    let cancelled = false;
    initializeRegistry()
      .then(() => {
        if (cancelled) return;
        setAgents(getAllAgentConfigs());
        setInitialized(true);
        setLoading(false);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : 'Failed to load agent configs');
      });

    return () => { cancelled = true; };
  }, []);

  // Subscribe to changes via listener
  useEffect(() => {
    const unsubscribe = onAgentsChanged((changedIds) => {
      if (changedIds.length > 0) {
        setAgents(getAllAgentConfigs());
        setVersion((v) => v + 1);
      }
    });
    return unsubscribe;
  }, []);

  // Listen for DOM events (for components that mount after initial sync)
  useEffect(() => {
    const handler = () => {
      setAgents(getAllAgentConfigs());
      setInitialized(isInitialized());
    };
    window.addEventListener('agent-configs-updated', handler);
    return () => window.removeEventListener('agent-configs-updated', handler);
  }, []);

  
  const refresh = useCallback(async () => {
    try {
      setLoading(true);
      await syncNow();
      setAgents(getAllAgentConfigs());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setLoading(false);
    }
  }, []);

  const memoizedAgents = useMemo(() => agents, [agents]);

  return {
    agents: memoizedAgents,
    isInitialized: initialized,
    isLoading: loading,
    error,
    refresh,
  };
}
