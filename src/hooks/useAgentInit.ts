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
  toolId?: string;
  status: 'checking' | 'downloading' | 'installing' | 'verifying' | 'done' | 'skipped' | 'error' | 'result';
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

        const defaultAgent = result.agents?.length
          ? result.agents.find((a) => a.isDefault)
          : null;

        if (defaultAgent) {
          const dbStates = await loadActivationStates();

          if (!dbStates[defaultAgent.id]) {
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
            window.dispatchEvent(new CustomEvent('agent-activation-changed'));
          }
        }

        try {
          setState((prev) => ({
            ...prev,
            status: 'installing-tools',
            toolInstallProgress: { status: 'checking' },
          }));

          const res = await fetch('/api/cli-tools/install-bundled', { method: 'POST' });
          if (!res.ok || !res.body) {
            throw new Error('Install request failed');
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data: ')) continue;
              try {
                const event = JSON.parse(trimmed.slice(6));
                setState((prev) => ({
                  ...prev,
                  toolInstallProgress: {
                    toolId: event.toolId,
                    status: event.status,
                    percent: event.percent,
                    error: event.error,
                  },
                }));
              } catch {
                // skip malformed event
              }
            }
          }

          setState((prev) => ({
            ...prev,
            toolInstallProgress: { status: 'done', percent: 100 },
          }));
        } catch {
          // Non-critical: bundled tool installation failure should not block startup
        }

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
