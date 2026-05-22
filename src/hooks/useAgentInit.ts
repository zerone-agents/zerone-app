'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import type { RemoteAgent } from '@/types';
import { refreshAgentsIfNeeded } from '@/lib/remote-agents';
import {
  loadActivationStates,
  activateAgentSkills,
  persistActivation,
} from '@/lib/agent-activation';
import type { ActivateProgress } from '@/lib/agent-activation';
export type AgentInitStatus = 'idle' | 'loading' | 'activating' | 'installing-tools' | 'done' | 'error';

export interface ToolInstallProgress {
  status: 'checking' | 'downloading' | 'installing' | 'verifying' | 'done' | 'skipped' | 'error';
  percent?: number;
  error?: string;
}

export interface AgentInitState {
  status: AgentInitStatus;
  agent: RemoteAgent | null;
  completedCount: number;
  totalCount: number;
  error: string | null;
  toolInstallProgress: ToolInstallProgress | null;
}

export function useAgentInit() {
  const [state, setState] = useState<AgentInitState>({
    status: 'idle',
    agent: null,
    completedCount: 0,
    totalCount: 0,
    error: null,
    toolInstallProgress: null,
  });
  const initializedRef = useRef(false);
  const [trigger, setTrigger] = useState(0);

  useEffect(() => {
    void trigger;

    const run = async () => {
      if (initializedRef.current) return;
      initializedRef.current = true;

      setState((prev) => ({ ...prev, status: 'loading', error: null }));

      try {
        const result = await refreshAgentsIfNeeded();
        if (!result.agents || result.agents.length === 0) {
          setState((prev) => ({ ...prev, status: 'done' }));
          return;
        }

        const dbStates = await loadActivationStates();
        const defaultAgent = result.agents.find((a) => a.isDefault);

        if (!defaultAgent) {
          setState((prev) => ({ ...prev, status: 'done' }));
          return;
        }

        if (dbStates[defaultAgent.id]) {
          setState((prev) => ({ ...prev, status: 'done' }));
          return;
        }

        const totalCount = defaultAgent.config.defaultSkills?.length ?? 0;
        setState((prev) => ({
          ...prev,
          status: 'activating',
          agent: defaultAgent,
          totalCount,
          completedCount: 0,
        }));

        await activateAgentSkills(defaultAgent, (progress: ActivateProgress) => {
          setState((prev) => ({
            ...prev,
            completedCount: progress.completedCount,
            totalCount: progress.totalCount,
          }));
        });

        await persistActivation(defaultAgent.id, true);

        try {
          setState((prev) => ({
            ...prev,
            status: 'installing-tools',
            toolInstallProgress: { status: 'downloading', percent: 0 },
          }));

          const res = await fetch('/api/cli-tools/install-bundled', { method: 'POST' });
          if (res.ok) {
            setState((prev) => ({
              ...prev,
              toolInstallProgress: { status: 'done', percent: 100 },
            }));
          }
        } catch {
          // Non-critical: bundled tool installation failure should not block startup
        }

        window.dispatchEvent(new CustomEvent('agent-activation-changed'));

        setState((prev) => ({ ...prev, status: 'done' }));
      } catch {
        setState((prev) => ({
          ...prev,
          status: 'error',
          error: 'Network error',
        }));
      }
    };

    void run();
  }, [trigger]);

  const retry = useCallback(() => {
    initializedRef.current = false;
    setState({
      status: 'idle',
      agent: null,
      completedCount: 0,
      totalCount: 0,
      error: null,
      toolInstallProgress: null,
    });
    setTrigger((t) => t + 1);
  }, []);

  return { state, retry };
}
