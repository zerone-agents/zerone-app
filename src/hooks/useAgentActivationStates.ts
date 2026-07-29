'use client';

import { useState, useEffect, useCallback } from 'react';

export function useAgentActivationStates() {
  const [activationStates, setActivationStates] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const doFetch = () => {
      fetch('/api/agents/activation-states')
        .then((res) => res.json())
        .then((data: { states: Record<string, boolean> }) => {
          if (!cancelled) setActivationStates(data.states);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };
    doFetch();
    const handleChanged = () => doFetch();
    window.addEventListener('agent-activation-changed', handleChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('agent-activation-changed', handleChanged);
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/agents/activation-states');
      if (!res.ok) return;
      const data = (await res.json()) as { states: Record<string, boolean> };
      setActivationStates(data.states);
    } catch {}
  }, []);

  const setActivation = useCallback(async (agentId: string, isActive: boolean) => {
    setActivationStates(prev => ({ ...prev, [agentId]: isActive }));
    try {
      await fetch('/api/agents/activation-states', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId, isActive }),
      });
    } catch {}
  }, []);

  return { activationStates, loading, refresh, setActivation };
}
