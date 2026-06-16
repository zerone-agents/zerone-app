'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type {
  RemoteAgent,
  AgentActivationState,
  SkillDownloadStatus,
} from '@/types';
import {
  isSkillInstalled,
  fetchSkillMeta,
  installCloudSkill,
  persistActivation,
  persistAgentSetup,
  loadActivationStates,
  CONCURRENCY,
} from '@/lib/agent-activation';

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
                meta.fileHash,
                meta.type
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

        await persistAgentSetup([agent]);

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

      if (skillNames.length === 0) {
        await persistAgentSetup([agent]);
      }

      await persistActivation(agent.id, true);
      window.dispatchEvent(new CustomEvent('agent-activation-changed'));
      void fetch(`/api/memory`).catch(() => {});
    },
    [updateSkillStatus]
  );

  useEffect(() => {
    if (agents.length === 0 || initializedRef.current) return;
    initializedRef.current = true;

    const initialize = async () => {
      const dbStates = await loadActivationStates();

      const activatedAgents: RemoteAgent[] = [];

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
          activatedAgents.push(agent);
        }
      }

      if (activatedAgents.length === 0) return;

      try {
        const ids = activatedAgents.map((a) => a.id).join(',');
        const res = await fetch(`/api/agents/skills-count?agentIds=${encodeURIComponent(ids)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { skills: Record<string, string[]> };
        const skillsMap = data.skills ?? {};

        const agentsToRepair: RemoteAgent[] = [];
        for (const agent of activatedAgents) {
          const existing = skillsMap[agent.id];
          if ((!existing || existing.length === 0) && (agent.config.defaultSkills?.length ?? 0) > 0) {
            console.warn(`[agent-activation] Agent "${agent.id}" activated but has no agent_skills — repairing`);
            agentsToRepair.push(agent);
          }
        }
        if (agentsToRepair.length > 0) {
          await persistAgentSetup(agentsToRepair);
        }
      } catch (err) {
        console.error('[agent-activation] Failed to repair agent skills:', err);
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

  const deactivateAgent = useCallback(
    async (agent: RemoteAgent) => {
      setActivationMap((prev) => {
        const copy = { ...prev };
        delete copy[agent.id];
        return copy;
      });
      await persistActivation(agent.id, false);
      window.dispatchEvent(new CustomEvent('agent-activation-changed'));
    },
    []
  );

  return { activationMap, activateAgent, retryAgent, deactivateAgent };
}
