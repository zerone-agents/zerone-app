import { readdirSync } from 'node:fs';
import path from 'node:path';
import {
  getDb, getCloudSkill, removeAgentSkill, separateCloudSkillSetting, setAgentSkillEnabled,
} from './db';
import { getZeroneSkillsDir } from './skill-scanner';
import { readSkillVersion, skillTargetId } from './skill-installation';
import { discoverSkills } from './skill-resolver';

// Run inside the same transaction as a local toggle, reset or uninstall.
// Copy ambiguous disables before touching the local row. Never copy a grant.
export function protectLegacyPreferences(inventory: Awaited<ReturnType<typeof discoverSkills>>, keys: Set<string>) {
  const db = getDb();
  // A bare name may be the declaration of a differently named package.
  // Snapshot only existing legacy opt-outs, never grants or explicit local choices.
  const hasLegacyDisable = db.prepare(`
    SELECT 1 FROM agent_skills WHERE skill_name = ? AND enabled = 0 AND preference_locked = 0 LIMIT 1
  `);
  const affected = [...keys].filter(key => hasLegacyDisable.get(key));
  if (affected.length) {
    const save = db.prepare(`
      INSERT OR IGNORE INTO pending_skill_disables (skill_name, target_id, agent_id)
      SELECT ?, ?, agent_id FROM agent_skills
      WHERE skill_name = ? AND enabled = 0 AND preference_locked = 0
    `);
    const root = getZeroneSkillsDir();
    const registered = new Set(inventory.records.map(record => record.skillName));
    // A directory without SKILL.md is invisible to SDK discovery. Keep the
    // original declaration key until confirmation proves which package owns it.
    let folders: string[] = [];
    try {
      folders = readdirSync(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    for (const folder of folders) {
      if (registered.has(folder) || !readSkillVersion(folder)) continue;
      const targetId = skillTargetId({ dir: path.join(root, folder), source: 'cloud' });
      if (!targetId) continue;
      for (const key of affected) save.run(key, targetId, key);
    }
  }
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
          AND NOT EXISTS (SELECT 1 FROM legacy_skill_resets r
            WHERE r.agent_id = agent_skills.agent_id AND r.setting_key = ?)
        ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = 0 WHERE preference_locked = 0
      `).run(key, name, key);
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
      if (enabled === null && inventory.legacyNames.has(record.skillName)) {
        getDb().prepare('INSERT OR IGNORE INTO legacy_skill_resets (agent_id, setting_key) VALUES (?, ?)')
          .run(agentId, key);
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
