import {
  getDb, getCloudSkill, removeAgentSkill, separateCloudSkillSetting, setAgentSkillEnabled,
} from './db';
import { discoverSkills } from './skill-resolver';

// Run inside the same transaction as a local toggle, reset or uninstall.
// Copy ambiguous disables before touching the local row. Never copy a grant.
export function protectLegacyPreferences(inventory: Awaited<ReturnType<typeof discoverSkills>>, keys: Set<string>) {
  const db = getDb();
  for (const [pkg, names] of inventory.legacyNames) {
    const key = inventory.packages.get(pkg)!;
    if (keys.has(pkg) && key !== pkg && getCloudSkill(pkg)?.settingKey === pkg) {
      separateCloudSkillSetting(pkg, [], true, key);
    }
    for (const name of names) {
      if (!keys.has(name)) continue;
      db.prepare(`
        INSERT INTO agent_skills (agent_id, skill_name, enabled)
        SELECT agent_id, ?, 0 FROM agent_skills WHERE skill_name = ? AND enabled = 0 AND preference_locked = 0
        ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = 0 WHERE preference_locked = 0
      `).run(key, name);
    }
  }
}

// Check the original key under the write lock before applying the user's choice.
export async function applySkillPreference(agentId: string, key: string, enabled: boolean | null, expected?: boolean | null) {
  const inventory = await discoverSkills();
  return getDb().transaction(() => {
    const item = inventory.resolve(agentId).rows.find(row => row.settingKey === key);
    if (!item || item.reason === 'unconfirmed' || (expected !== undefined && expected !== (item.preference ?? null))) return false;
    if (!item.isCloud) protectLegacyPreferences(inventory, new Set([key]));
    if (item.isCloud) {
      const record = inventory.records.find(row => inventory.packages.get(row.skillName) === key);
      if (!record || getCloudSkill(record.skillName)?.settingKey !== record.settingKey) return false;
      if (enabled === null && record.legacyPackage) {
        // A legacy opt-out may only become visible when a newer package
        // restores the declaration. Reset that alias for this Agent alone.
        const clear = getDb().prepare(`
          DELETE FROM agent_skills WHERE agent_id = ? AND skill_name = ?
            AND enabled = 0 AND preference_locked = 0
        `);
        for (const alias of inventory.aliases.get(record.skillName) ?? []) clear.run(agentId, alias);
      }
      if (record.settingKey === record.skillName) {
        separateCloudSkillSetting(record.skillName, inventory.aliases.get(record.skillName) ?? [],
          inventory.localNames.has(record.skillName), key);
      }
    }
    if (enabled === null) removeAgentSkill(agentId, key);
    else setAgentSkillEnabled(agentId, key, enabled);
    return true;
  }).immediate();
}
