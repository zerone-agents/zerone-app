import {
  getDb, getCloudSkill, removeAgentSkill, separateCloudSkillSetting, setAgentSkillEnabled,
} from './db';
import { discoverSkills } from './skill-resolver';

// Only an explicit settings command can split a legacy switch. Check the
// original key again under the write lock before applying the user's choice.
export async function applySkillPreference(agentId: string, key: string, enabled: boolean | null, expected?: boolean | null) {
  const inventory = await discoverSkills();
  return getDb().transaction(() => {
    const item = inventory.resolve(agentId).rows.find(row => row.settingKey === key);
    if (!item || (expected !== undefined && expected !== (item.preference ?? null))) return false;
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
