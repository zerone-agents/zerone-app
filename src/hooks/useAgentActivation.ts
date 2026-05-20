'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type {
  RemoteAgent,
  AgentActivationState,
  SkillDownloadStatus,
  BackendSkillMeta,
} from '@/types';
import { ipcFetch } from '@/lib/ipc-fetch';

const CONCURRENCY = 3;

async function isSkillInstalled(name: string): Promise<boolean> {
  try {
    const res = await fetch(
      `/api/skills/check-installed?name=${encodeURIComponent(name)}`
    );
    if (res.ok) {
      const data = (await res.json()) as { installed: boolean };
      return data.installed;
    }
  } catch {
    // ignore
  }
  return false;
}

async function fetchSkillMeta(name: string): Promise<BackendSkillMeta | null> {
  const json = (await ipcFetch(
    `/api/v1/skills/${encodeURIComponent(name)}`
  )) as Record<string, unknown> | null;
  if (!json) return null;
  const data = json.data as Record<string, unknown> | undefined;
  if (!json.success || !data) return null;
  return data as unknown as BackendSkillMeta;
}

async function installCloudSkill(
  name: string,
  url: string,
  fileHash?: string
): Promise<boolean> {
  try {
    const res = await fetch('/api/skills/install-cloud', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, url, fileHash }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function persistActivation(agentId: string, isActive: boolean): Promise<void> {
  try {
    await fetch('/api/agents/activation-states', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, isActive }),
    });
  } catch {
    // ignore
  }
}

async function loadActivationStates(): Promise<Record<string, boolean>> {
  try {
    const res = await fetch('/api/agents/activation-states');
    if (res.ok) {
      const data = (await res.json()) as { states: Record<string, boolean> };
      return data.states;
    }
  } catch {
    // ignore
  }
  return {};
}

export function useAgentActivation(agents: RemoteAgent[]) {
  const [activationMap, setActivationMap] = useState<
    Record<string, AgentActivationState>
  >({});
  const initializedRef = useRef(false);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  const updateSkillStatus = useCallback(
    (
      agentId: string,
      skillName: string,
      status: SkillDownloadStatus
    ) => {
      setActivationMap((prev) => {
        const current = prev[agentId];
        if (!current) return prev;
        const newSkillStatuses = {
          ...current.skillStatuses,
          [skillName]: status,
        };
        const completedCount = Object.values(newSkillStatuses).filter(
          (s) => s === 'done' || s === 'skipped'
        ).length;
        const allDone = completedCount === current.totalCount;
        const hasError = Object.values(newSkillStatuses).some(
          (s) => s === 'error'
        );
        return {
          ...prev,
          [agentId]: {
            ...current,
            skillStatuses: newSkillStatuses,
            completedCount,
            status: allDone
              ? 'activated'
              : hasError
                ? 'error'
                : 'downloading',
          },
        };
      });
    },
    []
  );

  const activateAgent = useCallback(
    async (agent: RemoteAgent) => {
      const skillNames = agent.config.defaultSkills ?? [];

      const initialState: AgentActivationState = {
        status: skillNames.length === 0 ? 'activated' : 'downloading',
        skillStatuses: {},
        completedCount: 0,
        totalCount: skillNames.length,
      };
      setActivationMap((prev) => ({ ...prev, [agent.id]: initialState }));

      if (skillNames.length > 0) {
        let index = 0;
        const nextSkill = async (): Promise<void> => {
          while (index < skillNames.length) {
            const i = index++;
            const skillName = skillNames[i];
            updateSkillStatus(agent.id, skillName, 'downloading');

            try {
              const installed = await isSkillInstalled(skillName);
              if (installed) {
                updateSkillStatus(agent.id, skillName, 'skipped');
                continue;
              }

              const meta = await fetchSkillMeta(skillName);
              if (!meta) {
                updateSkillStatus(agent.id, skillName, 'error');
                continue;
              }

              const success = await installCloudSkill(
                meta.name,
                meta.url,
                meta.fileHash
              );
              updateSkillStatus(
                agent.id,
                skillName,
                success ? 'done' : 'error'
              );
            } catch {
              updateSkillStatus(agent.id, skillName, 'error');
            }
          }
        };

        const workers = Array.from(
          { length: Math.min(CONCURRENCY, skillNames.length) },
          () => nextSkill()
        );
        await Promise.all(workers);

        try {
          await fetch('/api/agents/sync-skills', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agentId: agent.id, skillNames }),
          });
        } catch {
          // Non-critical
        }

        setActivationMap((prev) => {
          const current = prev[agent.id];
          if (!current) return prev;
          const hasError = Object.values(current.skillStatuses).some(
            (s) => s === 'error'
          );
          return {
            ...prev,
            [agent.id]: {
              ...current,
              status: hasError ? 'error' : 'activated',
            },
          };
        });
      }

      await persistActivation(agent.id, true);
    },
    [updateSkillStatus]
  );

  useEffect(() => {
    if (agents.length === 0 || initializedRef.current) return;
    initializedRef.current = true;

    const initialize = async () => {
      const dbStates = await loadActivationStates();

      for (const agent of agentsRef.current) {
        if (dbStates[agent.id]) {
          setActivationMap((prev) => ({
            ...prev,
            [agent.id]: {
              status: 'activated',
              skillStatuses: {},
              completedCount: 0,
              totalCount: 0,
            },
          }));
        }
      }

      const defaultAgent = agentsRef.current.find((a) => a.isDefault);
      if (defaultAgent && !dbStates[defaultAgent.id]) {
        await activateAgent(defaultAgent);
      }
    };

    void initialize();
  }, [agents, activateAgent]);

  const retryAgent = useCallback(
    async (agent: RemoteAgent) => {
      setActivationMap((prev) => {
        const copy = { ...prev };
        delete copy[agent.id];
        return copy;
      });
      await activateAgent(agent);
    },
    [activateAgent]
  );

  return { activationMap, activateAgent, retryAgent };
}
