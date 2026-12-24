import type { RemoteAgent, BackendSkillMeta } from '@/types';
import type { TranslationKey } from '@/i18n';
import { ipcFetch } from '@/lib/ipc-fetch';

export const CONCURRENCY = 3;

export interface SkillStatus {
  name: string;
  installed: boolean;
  uninstalled?: boolean;
  hash?: string | null;
  version?: string;
}

export async function loadSkillStatuses(names: string[]): Promise<Map<string, SkillStatus>> {
  if (!names.length) return new Map();
  const endpoint = '/api/skills/check-installed';
  const res = names.length === 1
    ? await fetch(endpoint + '?name=' + encodeURIComponent(names[0]))
    : await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names }),
      });
  if (!res.ok) throw new Error('Cannot check installed skills');
  const data = await res.json();
  const rows: SkillStatus[] = names.length === 1 ? [{ ...data, name: names[0] }] : data.skills;
  return new Map(rows.map(row => [row.name, row]));
}

export async function shouldSkipDefaultSkillInstall(name: string, inventory?: Map<string, SkillStatus>): Promise<boolean> {
  try {
    const status = (inventory ?? await loadSkillStatuses([name])).get(name);
    return !!(status?.installed || status?.uninstalled);
  } catch {
    return false;
  }
}

export async function fetchSkillMeta(name: string): Promise<BackendSkillMeta | null> {
  const json = (await ipcFetch(
    `/api/v1/skills/${encodeURIComponent(name)}`
  )) as Record<string, unknown> | null;
  if (!json) return null;
  const data = json.data as Record<string, unknown> | undefined;
  if (!json.success || !data) return null;
  return data as unknown as BackendSkillMeta;
}

export type ConfirmLegacyUpdate = (paths: { directory: string; backupRoot: string }) => boolean;

export function confirmLegacyUpdate(t: (key: TranslationKey, params: Record<string, string>) => string): ConfirmLegacyUpdate {
  return paths => window.confirm(t('skills.confirmLegacyUpdate', paths));
}

export async function installCloudSkill(
  { name, url, fileHash, type }: Pick<BackendSkillMeta, 'name' | 'url'> & Partial<Pick<BackendSkillMeta, 'fileHash' | 'type'>>,
  mode: 'automatic' | { restoreAgentId: string } | { confirm: ConfirmLegacyUpdate; updateOnly?: boolean } = 'automatic',
  version?: string,
): Promise<{ ok: boolean; status: number; cancelled?: boolean }> {
  try {
    const intent = mode === 'automatic' ? { automatic: true }
      : 'confirm' in mode ? { updateOnly: mode.updateOnly } : { restoreAgentId: mode.restoreAgentId };
    const endpoint = version ? '/api/skills/' + encodeURIComponent(name) + '/versions' : '/api/skills/install-cloud';
    const send = (legacyTargetId?: string) => fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, url, fileHash, type, version, ...intent, legacyTargetId }),
    });
    let res = await send();
    if (res.status === 409 && mode !== 'automatic' && 'confirm' in mode) {
      const details = await res.json().catch(() => null);
      if (typeof details?.legacyTargetId === 'string' && typeof details.directory === 'string'
        && typeof details.backupRoot === 'string') {
        const { directory, backupRoot, legacyTargetId } = details;
        if (!mode.confirm({ directory, backupRoot })) return { ok: false, status: 409, cancelled: true };
        res = await send(legacyTargetId);
      }
    }
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

export async function persistActivation(agentId: string, isActive: boolean): Promise<void> {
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

export async function initializeAgentSkills(agentId: string): Promise<void> {
  try {
    await fetch(`/api/agents/${encodeURIComponent(agentId)}/initialize-skills`, {
      method: 'POST',
    });
  } catch {
    // Non-critical: activation remains usable and initialization is retried on next activation.
  }
}

export async function loadActivationStates(): Promise<Record<string, boolean>> {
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

export async function persistAgentSetup(agents: RemoteAgent[]): Promise<void> {
  if (agents.length === 0) return;

  try {
    await fetch('/api/agents/persist-configs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agents: agents.map(a => ({ id: a.id, config: a.config, subagents: a.subagents })),
      }),
    });
  } catch {
    // Non-critical
  }
}

export interface ActivateProgress {
  completedCount: number;
  totalCount: number;
}

export async function activateAgentSkills(
  agent: RemoteAgent,
  onProgress?: (progress: ActivateProgress) => void
): Promise<{ success: boolean; completedCount: number; totalCount: number }> {
  const skillNames = agent.config.defaultSkills ?? [];
  const totalCount = skillNames.length;

  if (totalCount === 0) {
    await persistAgentSetup([agent]);
    await initializeAgentSkills(agent.id);
    return { success: true, completedCount: 0, totalCount: 0 };
  }

  const inventory = await loadSkillStatuses(skillNames).catch(() => undefined);
  let completedCount = 0;
  let index = 0;

  const nextSkill = async (): Promise<void> => {
    while (index < skillNames.length) {
      const skillName = skillNames[index++];

      try {
        if (await shouldSkipDefaultSkillInstall(skillName, inventory)) {
          completedCount++;
          onProgress?.({ completedCount, totalCount });
          continue;
        }

        const meta = await fetchSkillMeta(skillName);
        if (!meta) {
          completedCount++;
          onProgress?.({ completedCount, totalCount });
          continue;
        }

        await installCloudSkill(meta);
        completedCount++;
        onProgress?.({ completedCount, totalCount });
      } catch {
        completedCount++;
        onProgress?.({ completedCount, totalCount });
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(CONCURRENCY, skillNames.length) },
    () => nextSkill()
  );
  await Promise.all(workers);

  await persistAgentSetup([agent]);
  await initializeAgentSkills(agent.id);

  return { success: true, completedCount, totalCount };
}
