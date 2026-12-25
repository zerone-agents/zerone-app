import { readdirSync } from 'node:fs';
import path from 'node:path';
import {
  flushObservedLegacyDeclarations, getDb, getCloudSkill, preserveLegacyDisables, removeAgentSkill,
  separateCloudSkillSetting, setAgentSkillEnabled,
} from './db';
import { getZeroneSkillsDir } from './skill-scanner';
import { isCloudDirectory, readSkillVersion, skillTargetId } from './skill-installation';
import { discoverSkills } from './skill-resolver';

// Run inside the same transaction as a local toggle, reset or uninstall.
// Copy ambiguous disables before touching the local row. Never copy a grant.
export function protectLegacyPreferences(inventory: Awaited<ReturnType<typeof discoverSkills>>, keys: Set<string>) {
  const db = getDb();
  flushObservedLegacyDeclarations(db);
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
    const registered = new Map(inventory.records.map(record => [record.skillName, record]));
    // Even a registered package may have an unreadable sibling declaration.
    // Keep unresolved names scoped to the installation that might own them.
    let folders: string[] = [];
    try {
      folders = readdirSync(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    for (const folder of folders) {
      const record = registered.get(folder);
      const known = inventory.legacyNames.get(folder);
      if (record ? !known || !isCloudDirectory(record) : !readSkillVersion(folder)) continue;
      const targetId = skillTargetId({ dir: path.join(root, folder), source: 'cloud' });
      if (!targetId) continue;
      for (const key of affected) {
        // The registered package switch and readable aliases are handled below.
        if (record && (key === folder || known?.has(key))) continue;
        save.run(key, targetId, key);
      }
    }
  }
  for (const [pkg, names] of inventory.legacyNames) {
    const key = inventory.packages.get(pkg)!;
    if (keys.has(pkg) && key !== pkg && getCloudSkill(pkg)?.settingKey === pkg) {
      separateCloudSkillSetting(pkg, [], true, key);
    }
    preserveLegacyDisables(key, [...names].filter(name => keys.has(name)));
  }
}

// Check the original key under the write lock before applying the user's choice.
export async function applySkillPreference(agentId: string, key: string, enabled: boolean | null, expected?: boolean | null) {
  const inventory = await discoverSkills();
  return getDb().transaction(() => {
    const item = inventory.resolve(agentId).rows.find(row => row.settingKey === key);
    if (!item || item.reason === 'unconfirmed' || (expected !== undefined && expected !== (item.preference ?? null))) return false;
    if (item.isCloud) {
      const record = inventory.records.find(row => inventory.packages.get(row.skillName) === key);
      if (!record || getCloudSkill(record.skillName)?.settingKey !== record.settingKey) return false;
      flushObservedLegacyDeclarations(getDb());
      if (enabled === null && inventory.legacyNames.has(record.skillName)) {
        getDb().prepare('INSERT OR IGNORE INTO legacy_skill_resets (agent_id, setting_key) VALUES (?, ?)')
          .run(agentId, key);
      }
      if (record.settingKey === record.skillName) {
        separateCloudSkillSetting(record.skillName, inventory.aliases.get(record.skillName) ?? [],
          inventory.localNames.has(record.skillName), key);
      }
    } else {
      protectLegacyPreferences(inventory, new Set([key]));
    }
    if (enabled === null) removeAgentSkill(agentId, key);
    else setAgentSkillEnabled(agentId, key, enabled);
    return true;
  }).immediate();
}
