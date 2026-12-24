import { randomUUID } from 'node:crypto';
import { getDb } from './connection';

export interface CloudSkillRecord {
  skillName: string;
  settingKey: string;
  installationId: string | null;
  legacyPackage: number;
  fileHash: string | null;
  type: string | null;
  installedAt: string;
  updatedAt: string | null;
}

export function upsertCloudSkill(skillName: string, fileHash: string | null, type?: string | null, installationId?: string): void {
  const db = getDb();
  // Reserve the bare name for local skills, even when the package arrives first.
  // Updates retain the original key, including NULL for pre-migration packages.
  db.prepare(`
    INSERT INTO cloud_skills (skill_name, file_hash, type, setting_key, installation_id, installed_at, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(skill_name) DO UPDATE SET
      installation_id = COALESCE(excluded.installation_id, cloud_skills.installation_id),
      file_hash = CASE WHEN excluded.installation_id IS NOT NULL THEN excluded.file_hash
                       ELSE COALESCE(excluded.file_hash, cloud_skills.file_hash) END,
      type = COALESCE(excluded.type, cloud_skills.type),
      updated_at = datetime('now')
  `).run(skillName, fileHash, type ?? null, `cloud:${randomUUID()}`, installationId ?? null);
}

// The old versions endpoint wrote no DB row. Bind its opt-ins to this
// directory only, without granting permission to overwrite it automatically.
export function registerLegacyVersion(name: string, targetId: string) {
  if (wasCloudSkillUninstalled(name)) return;
  getDb().prepare(`
    INSERT OR IGNORE INTO cloud_skills (skill_name, setting_key, installation_id, type, legacy_package)
    VALUES (?, ?, ?, 'expert', 1)
  `).run(name, `cloud:${randomUUID()}`, 'unverified:' + targetId);
}

const selectCloudSkills = `
  SELECT skill_name AS skillName, COALESCE(setting_key, skill_name) AS settingKey,
         installation_id AS installationId, legacy_package AS legacyPackage, file_hash AS fileHash, type, installed_at AS installedAt, updated_at AS updatedAt
  FROM cloud_skills
`;

export function getCloudSkill(skillName: string): CloudSkillRecord | null {
  const row = getDb().prepare(`${selectCloudSkills} WHERE skill_name = ?`).get(skillName);
  return (row as CloudSkillRecord | undefined) ?? null;
}

export function getAllCloudSkills(): CloudSkillRecord[] {
  return getDb().prepare(selectCloudSkills).all() as CloudSkillRecord[];
}

export function wasCloudSkillUninstalled(name: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM cloud_skill_uninstalls WHERE skill_name = ?').get(name);
}

// Called in the installation transaction before default seeding can see
// the new key. Only the agent whose user confirmed restore opts back in.
export function restoreCloudSkillPreferences(name: string, restoreAgentId?: string): void {
  if (!wasCloudSkillUninstalled(name)) return;
  const db = getDb();
  // A later version may bring back declarations missing at uninstall.
  db.prepare(`
    UPDATE cloud_skills SET legacy_package = (
      SELECT legacy_package FROM cloud_skill_uninstalls WHERE skill_name = ?
    ) WHERE skill_name = ?
  `).run(name, name);
  const key = getCloudSkill(name)!.settingKey;
  db.prepare(`
    INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
    SELECT agent_id, ?, 0, 1 FROM uninstalled_skill_disables
    WHERE skill_name = ? AND agent_id IS NOT ?
  `).run(key, name, restoreAgentId ?? null);
  if (restoreAgentId) {
    db.prepare(`
      INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
      VALUES (?, ?, 1, 1)
      ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = 1, preference_locked = 1
    `).run(restoreAgentId, key);
  }
  db.prepare('DELETE FROM uninstalled_skill_disables WHERE skill_name = ?').run(name);
  db.prepare('DELETE FROM cloud_skill_uninstalls WHERE skill_name = ?').run(name);
}

// Snapshot only keys owned by this package, before deleting its switches.
export function removeCloudSkill(skillName: string, keys: ReadonlySet<string>): void {
  const db = getDb();
  const remember = db.prepare(`
    INSERT OR IGNORE INTO uninstalled_skill_disables (skill_name, agent_id)
    SELECT ?, agent_id FROM agent_skills WHERE skill_name = ? AND enabled = 0
  `);
  for (const key of keys) remember.run(skillName, key);
  db.prepare(`
    INSERT OR REPLACE INTO cloud_skill_uninstalls (skill_name, legacy_package)
    SELECT skill_name, legacy_package OR setting_key IS NULL FROM cloud_skills WHERE skill_name = ?
  `).run(skillName);
  db.prepare('DELETE FROM cloud_skills WHERE skill_name = ?').run(skillName);
}

// Keep the split even if the local file later disappears. Its old bare-name
// setting must never become a grant for the package.
export function separateCloudSkillSetting(name: string, aliases: readonly string[], shared: boolean): string {
  const db = getDb();
  return db.transaction(() => {
    const current = getCloudSkill(name);
    if (!current) throw new Error('Cloud skill no longer installed');
    if (current.settingKey !== name) return current.settingKey;
    const key = `cloud:${randomUUID()}`;
    db.prepare('UPDATE cloud_skills SET setting_key = ?, legacy_package = 1 WHERE skill_name = ?').run(key, name);
    // Old installations have no source information. Preserve a possible
    // explicit disable, but never copy an ambiguous grant to an expert.
    const copyDisabled = db.prepare(`
      INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled)
      SELECT agent_id, ?, 0 FROM agent_skills WHERE skill_name = ? AND enabled = 0 AND preference_locked = 0
    `);
    // A global listing may split the key before any agent is queried. Fold
    // every unambiguous declaration into it before the new key is visible.
    const removeAlias = db.prepare('DELETE FROM agent_skills WHERE skill_name = ? AND preference_locked = 0');
    for (const alias of aliases) {
      copyDisabled.run(key, alias);
      removeAlias.run(alias);
    }
    if (shared) {
      copyDisabled.run(key, name);
    } else {
      // An unambiguous package owns the old switch. Move both explicit values,
      // leaving the bare name free for a future local copy. Alias opt-outs win.
      db.prepare(`
        INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled)
        SELECT agent_id, ?, enabled FROM agent_skills WHERE skill_name = ?
      `).run(key, name);
      db.prepare('DELETE FROM agent_skills WHERE skill_name = ?').run(name);
    }
    return key;
  }).immediate();
}

// A version can temporarily omit declarations. Only upgraded packages may
// claim leftover bare disables, and a later manual toggle always wins.
export function reconcileLegacyDisables(owners: Map<string, string>, localNames: Set<string>): void {
  const db = getDb();
  const pending = db.prepare(`
    SELECT DISTINCT skill_name FROM agent_skills WHERE enabled = 0 AND preference_locked = 0
  `).pluck().all() as string[];
  const matches = pending.filter(name => localNames.has(name) || owners.has(name));
  if (!matches.length) return;
  db.transaction(() => {
    const lockLocal = db.prepare('UPDATE agent_skills SET preference_locked = 1 WHERE skill_name = ? AND enabled = 0');
    const merge = db.prepare(`
      INSERT INTO agent_skills (agent_id, skill_name, enabled)
      SELECT agent_id, ?, 0 FROM agent_skills WHERE skill_name = ? AND enabled = 0 AND preference_locked = 0
      ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = 0 WHERE preference_locked = 0
    `);
    const consume = db.prepare('DELETE FROM agent_skills WHERE skill_name = ? AND enabled = 0 AND preference_locked = 0');
    for (const alias of matches) {
      if (localNames.has(alias)) {
        lockLocal.run(alias);
      } else {
        merge.run(owners.get(alias), alias);
        consume.run(alias);
      }
    }
  }).immediate();
}
