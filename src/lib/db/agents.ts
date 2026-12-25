import { getDb } from './connection';

export function getAgentActivationState(agentId: string): boolean {
  const db = getDb();
  const row = db.prepare('SELECT is_active FROM agent_states WHERE agent_id = ?').get(agentId) as { is_active: number } | undefined;
  return row ? row.is_active === 1 : false;
}

export function setAgentActivationState(agentId: string, isActive: boolean): void {
  const db = getDb();
  const activatedAt = isActive ? new Date().toISOString() : null;
  db.prepare(`
    INSERT INTO agent_states (agent_id, is_active, activated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(agent_id) DO UPDATE SET
      is_active = excluded.is_active,
      activated_at = excluded.activated_at
  `).run(agentId, isActive ? 1 : 0, activatedAt);
}

export function getAllAgentActivationStates(): Record<string, boolean> {
  const db = getDb();
  const rows = db.prepare('SELECT agent_id, is_active FROM agent_states').all() as { agent_id: string; is_active: number }[];
  const result: Record<string, boolean> = {};
  for (const row of rows) {
    result[row.agent_id] = row.is_active === 1;
  }
  return result;
}

export interface AgentSkill {
  skillName: string;
  enabled: boolean;
}

export function getAgentSkillNames(agentId: string): string[] {
  const db = getDb();
  const rows = db.prepare('SELECT skill_name FROM agent_skills WHERE agent_id = ?').all(agentId) as { skill_name: string }[];
  return rows.map(r => r.skill_name);
}

export function getAgentSkills(agentId: string): AgentSkill[] {
  const db = getDb();
  const rows = db.prepare('SELECT skill_name, enabled FROM agent_skills WHERE agent_id = ?').all(agentId) as { skill_name: string; enabled: number }[];
  return rows.map(r => ({ skillName: r.skill_name, enabled: r.enabled === 1 }));
}

export function addAgentSkill(agentId: string, skillName: string, defaultEnabled: boolean = true): void {
  const db = getDb();
  db.prepare(
    'INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled) VALUES (?, ?, ?)'
  ).run(agentId, skillName, defaultEnabled ? 1 : 0);
}

export function setAgentSkillEnabled(agentId: string, skillName: string, enabled: boolean): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked) VALUES (?, ?, ?, 1)
    ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = excluded.enabled, preference_locked = 1
  `).run(agentId, skillName, enabled ? 1 : 0);
}

export function isSkillInAgent(agentId: string, skillName: string): boolean {
  const db = getDb();
  const row = db.prepare('SELECT 1 FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentId, skillName);
  return !!row;
}

export function removeAgentSkill(agentId: string, skillName: string): void {
  const db = getDb();
  db.prepare('DELETE FROM agent_skills WHERE agent_id = ? AND skill_name = ?').run(agentId, skillName);
}

export function getAgentsUsingSkill(skillName: string): string[] {
  const db = getDb();
  const rows = db.prepare('SELECT agent_id FROM agent_skills WHERE skill_name = ?').all(skillName) as { agent_id: string }[];
  return rows.map(r => r.agent_id);
}

export function removeSkillFromAllAgents(skillName: string): void {
  const db = getDb();
  db.prepare('DELETE FROM agent_skills WHERE skill_name = ?').run(skillName);
}

export function saveAgentConfigs(agents: Array<{ id: string; config: unknown; subagents?: string[] }>): void {
  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO agent_configs (agent_id, config_json, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(agent_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
  `);
  for (const agent of agents) {
    upsert.run(agent.id, JSON.stringify(agent));
  }
}

export function getAgentConfig(agentId: string): { id: string; config: Record<string, unknown>; subagents?: string[] } | null {
  const db = getDb();
  const row = db.prepare('SELECT config_json FROM agent_configs WHERE agent_id = ?').get(agentId) as { config_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.config_json) as { id: string; config: Record<string, unknown>; subagents?: string[] };
  } catch {
    return null;
  }
}

export function getAllAgentConfigs(): Array<{ id: string; config: Record<string, unknown>; subagents?: string[] }> {
  const db = getDb();
  const rows = db.prepare('SELECT config_json FROM agent_configs').all() as { config_json: string }[];
  const result: Array<{ id: string; config: Record<string, unknown>; subagents?: string[] }> = [];
  for (const row of rows) {
    try {
      result.push(JSON.parse(row.config_json) as { id: string; config: Record<string, unknown>; subagents?: string[] });
    } catch { /* skip corrupt rows */ }
  }
  return result;
}

export function readSkillPreferences(agentId: string) {
  const rows = getDb().prepare(`
    SELECT skill_name AS name, enabled, preference_locked AS explicit FROM agent_skills WHERE agent_id = ?
  `).all(agentId) as { name: string; enabled: number; explicit: number }[];
  return new Map(rows.map(row => [row.name, row]));
}

export function readLegacySkillResets(agentId: string) {
  return new Set(getDb().prepare('SELECT setting_key FROM legacy_skill_resets WHERE agent_id = ?')
    .pluck().all(agentId) as string[]);
}

export function readPendingSkillDisables(agentId: string) {
  const rows = getDb().prepare(`
    SELECT target_id AS targetId, skill_name AS name FROM pending_skill_disables WHERE agent_id = ?
  `).all(agentId) as { targetId: string; name: string }[];
  const pending = new Map<string, Set<string>>();
  for (const row of rows) {
    const names = pending.get(row.targetId) ?? new Set<string>();
    names.add(row.name);
    pending.set(row.targetId, names);
  }
  return pending;
}
