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

/** Check if a skill is already installed locally */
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

/** Fetch skill metadata from backend via Electron IPC (JWT auth) */
async function fetchSkillMeta(name: string): Promise<BackendSkillMeta | null> {
  const json = (await ipcFetch(
    `/api/v1/skills/${encodeURIComponent(name)}`
  )) as Record<string, unknown> | null;
  if (!json) return null;
  const data = json.data as Record<string, unknown> | undefined;
  if (!json.success || !data) return null;
  return data as unknown as BackendSkillMeta;
}

/** Install a single cloud skill via the install-cloud API route */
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

export function useAgentActivation(agents: RemoteAgent[]) {
  const [activationMap, setActivationMap] = useState<
    Record<string, AgentActivationState>
  >({});
  const runningRef = useRef(false);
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

      // Initialize state
      const initialState: AgentActivationState = {
        status: skillNames.length === 0 ? 'activated' : 'downloading',
        skillStatuses: {},
        completedCount: 0,
        totalCount: skillNames.length,
      };
      setActivationMap((prev) => ({ ...prev, [agent.id]: initialState }));

      // Agents with no skills are immediately activated
      if (skillNames.length === 0) return;

      // Process skills with concurrency control
      let index = 0;
      const nextSkill = async (): Promise<void> => {
        while (index < skillNames.length) {
          const i = index++;
          const skillName = skillNames[i];
          updateSkillStatus(agent.id, skillName, 'downloading');

          try {
            // Check if already installed
            const installed = await isSkillInstalled(skillName);
            if (installed) {
              updateSkillStatus(agent.id, skillName, 'skipped');
              continue;
            }

            // Fetch metadata from backend
            const meta = await fetchSkillMeta(skillName);
            if (!meta) {
              updateSkillStatus(agent.id, skillName, 'error');
              continue;
            }

            // Install via API route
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

      // Run with concurrency limit
      const workers = Array.from(
        { length: Math.min(CONCURRENCY, skillNames.length) },
        () => nextSkill()
      );
      await Promise.all(workers);

      // Sync skills to DB before marking as activated
      try {
        await fetch('/api/agents/sync-skills', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: agent.id, skillNames }),
        });
      } catch {
        // Non-critical: skill files are on disk, user can still use the agent
      }

      // Final state check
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
    },
    [updateSkillStatus]
  );

  // Auto-activate all agents when agents list changes
  useEffect(() => {
    if (agents.length === 0 || runningRef.current) return;
    runningRef.current = true;

    const activateAll = async () => {
      for (const agent of agentsRef.current) {
        await activateAgent(agent);
      }
      runningRef.current = false;
    };

    void activateAll();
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

  return { activationMap, retryAgent };
}
