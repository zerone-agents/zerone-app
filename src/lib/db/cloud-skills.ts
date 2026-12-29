import { randomUUID } from 'node:crypto';
import { getDb } from './connection';
import { flushObservedLegacyDeclarations, readObservedLegacyDeclarations } from './legacy-observations';

export interface CloudSkillRecord {
  skillName: string;
  settingKey: string;
  installationId: string | null;
  legacyPackage: number;
  commandNames: string | null;
  fileHash: string | null;
  type: string | null;
  installedAt: string;
  updatedAt: string | null;
  packageId: string | null;
  activeVersionId: string | null;
  versionChoice: string | null;
  revision: number;
}

export function isManagedCloudSkill(
  record: CloudSkillRecord | null | undefined,
): record is CloudSkillRecord & { packageId: string } {
  return !!record && typeof record.packageId === 'string' && record.packageId.length > 0;
}

export function upsertCloudSkill(skillName: string, fileHash: string | null, type?: string | null, installationId?: string, commands?: string[]): void {
  const db = getDb();
  // Reserve the bare name for local skills, even when the package arrives first.
  // Updates retain the original key, including NULL for pre-migration packages.
  db.prepare(`
    INSERT INTO cloud_skills (skill_name, file_hash, type, setting_key, installation_id, command_names, installed_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(skill_name) DO UPDATE SET
      command_names = COALESCE(excluded.command_names, cloud_skills.command_names),
      installation_id = COALESCE(excluded.installation_id, cloud_skills.installation_id),
      file_hash = CASE WHEN excluded.installation_id IS NOT NULL THEN excluded.file_hash
                       ELSE COALESCE(excluded.file_hash, cloud_skills.file_hash) END,
      type = COALESCE(excluded.type, cloud_skills.type),
      updated_at = datetime('now')
  `).run(skillName, fileHash, type ?? null, `cloud:${randomUUID()}`, installationId ?? null, commands ? JSON.stringify(commands) : null);
}

export function cloudSkillSettingKey(row: CloudSkillRecord) {
  return row.settingKey === row.skillName ? 'cloud:legacy:' + row.skillName : row.settingKey;
}

// Called under the write lock before removing local rows or replacing declarations.
// Keep the original rows for local copies and respect newer choices on both sides.
export function preserveLegacyDisables(
  key: string, names: readonly string[], pending?: { targetId: string; names: readonly string[] },
) {
  if (!names.length && !pending) return;
  const db = getDb();
  const targetId = pending?.targetId ?? null;
  if (pending) flushObservedLegacyDeclarations(db, [pending.targetId]);
  db.prepare(`
    INSERT INTO agent_skills (agent_id, skill_name, enabled)
    SELECT agent_id, ?, 0 FROM (
      SELECT agent_id FROM agent_skills
      WHERE (
        skill_name IN (SELECT value FROM json_each(?))
        OR (? IS NOT NULL AND EXISTS (SELECT 1 FROM legacy_installation_declarations d
          WHERE d.target_id = ? AND d.skill_name = agent_skills.skill_name))
      ) AND enabled = 0 AND preference_locked = 0
      UNION
      SELECT agent_id FROM pending_skill_disables p
      WHERE p.target_id = ? AND (
        p.skill_name IN (SELECT value FROM json_each(?))
        OR EXISTS (SELECT 1 FROM legacy_installation_declarations d
          WHERE d.target_id = p.target_id AND d.skill_name = p.skill_name)
      )
    ) AS disables
    WHERE NOT EXISTS (SELECT 1 FROM legacy_skill_resets r
      WHERE r.agent_id = disables.agent_id AND r.setting_key = ?)
    ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = 0 WHERE preference_locked = 0
  `).run(key, JSON.stringify(names), targetId, targetId, targetId, JSON.stringify(pending?.names ?? []), key);
  if (pending) {
    db.prepare('DELETE FROM pending_skill_disables WHERE target_id = ?').run(pending.targetId);
    db.prepare('DELETE FROM legacy_installation_declarations WHERE target_id = ?').run(pending.targetId);
  }
}

export function readLegacyInstallationDeclarations(targetIds: readonly string[]) {
  const result = new Map<string, Set<string>>();
  if (!targetIds.length) return result;
  const db = getDb();
  const rows = db.prepare(`
    SELECT target_id AS targetId, skill_name AS name FROM legacy_installation_declarations
    WHERE target_id IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify(targetIds)) as { targetId: string; name: string }[];
  for (const row of rows) {
    const names = result.get(row.targetId) ?? new Set<string>();
    names.add(row.name);
    result.set(row.targetId, names);
  }
  for (const [targetId, name] of readObservedLegacyDeclarations(db, targetIds)) {
    let merged = result.get(targetId);
    if (!merged) {
      merged = new Set();
      result.set(targetId, merged);
    }
    merged.add(name);
  }
  return result;
}

// The old versions endpoint wrote no DB row. Bind its opt-outs to this
// directory only, without granting permission to overwrite it automatically.
export function registerLegacyVersion(name: string, targetId: string, complete: boolean) {
  if (wasCloudSkillUninstalled(name)) return;
  const key = `cloud:${randomUUID()}`;
  const result = getDb().prepare(`
    INSERT OR IGNORE INTO cloud_skills (skill_name, setting_key, installation_id, type, legacy_package)
    VALUES (?, ?, ?, 'expert', ?)
  `).run(name, key, 'unverified:' + targetId, complete ? 0 : 1);
  return result.changes ? key : undefined;
}

const selectCloudSkills = `
  SELECT skill_name AS skillName, COALESCE(setting_key, skill_name) AS settingKey,
         command_names AS commandNames, installation_id AS installationId, legacy_package AS legacyPackage, file_hash AS fileHash, type, installed_at AS installedAt, updated_at AS updatedAt,
         package_id AS packageId, active_version_id AS activeVersionId, version_choice AS versionChoice, revision
  FROM cloud_skills
`;

export function getCloudSkill(skillName: string): CloudSkillRecord | null {
  const row = getDb().prepare(`${selectCloudSkills} WHERE skill_name = ?`).get(skillName);
  return (row as CloudSkillRecord | undefined) ?? null;
}

export function getAllCloudSkills(): CloudSkillRecord[] {
  // Uninstalled managed packages keep their logical row (stable packageId and
  // preferences) but are not active installations until restored.
  return getDb().prepare(`${selectCloudSkills} WHERE package_id IS NULL OR active_version_id IS NOT NULL`)
    .all() as CloudSkillRecord[];
}

export function wasCloudSkillUninstalled(name: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM cloud_skill_uninstalls WHERE skill_name = ? AND pending_backfill = 0').get(name);
}

export function hasPendingSkillBackfill(name: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM cloud_skill_uninstalls WHERE skill_name = ? AND pending_backfill = 1').get(name);
}

export function getUninstalledCloudSkillType(name: string): string | null | undefined {
  const row = getDb().prepare('SELECT skill_type FROM cloud_skill_uninstalls WHERE skill_name = ? AND pending_backfill = 0').get(name) as { skill_type: string | null } | undefined;
  return row ? row.skill_type : undefined;
}

export function hasLegacyCloudUninstall(name: string): boolean {
  return !!getDb().prepare(`
    SELECT 1 FROM cloud_skill_uninstalls
    WHERE skill_name = ? AND pending_backfill = 0 AND (legacy_package = 1 OR target_id IS NOT NULL)
  `).get(name);
}

export function getAllUninstalledCloudSkills(): Set<string> {
  return new Set(
    getDb().prepare('SELECT skill_name FROM cloud_skill_uninstalls WHERE pending_backfill = 0').pluck().all() as string[],
  );
}

// Called in the installation transaction before default seeding can see
// the new key. Only the agent whose user confirmed restore opts back in.
export function restoreCloudSkillPreferences(
  name: string,
  restoreAgentId?: string,
  declarations: readonly string[] = [],
): void {
  const uninstalled = wasCloudSkillUninstalled(name);
  const pendingBackfill = hasPendingSkillBackfill(name);
  if (!uninstalled && !pendingBackfill) return;
  const db = getDb();
  // A later version may bring back declarations missing at uninstall.
  // If the package was a known expert and reinstalled without a type, inherit
  // the archived expert type so preferences backfill immediately on same-hash reinstall.
  db.prepare(`
    UPDATE cloud_skills SET
      legacy_package = (SELECT legacy_package FROM cloud_skill_uninstalls WHERE skill_name = ?),
      type = COALESCE(type, (SELECT CASE WHEN skill_type = 'expert' THEN 'expert' ELSE NULL END FROM cloud_skill_uninstalls WHERE skill_name = ?))
    WHERE skill_name = ?
  `).run(name, name, name);
  const record = getCloudSkill(name)!;
  const key = record.settingKey;
  if (record.type === 'expert') {
    db.prepare(`
      INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
      SELECT agent_id, ?, 0, 1 FROM uninstalled_skill_disables
      WHERE skill_name = ? AND agent_id IS NOT ?
    `).run(key, name, restoreAgentId ?? null);
    if (declarations.length) {
      db.prepare(`
        INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
        SELECT p.agent_id, ?, 0, 1 FROM uninstalled_pending_skill_disables p
        JOIN cloud_skill_uninstalls u ON u.skill_name = p.package_name AND u.target_id = p.target_id
        WHERE p.package_name = ?
          AND p.skill_name IN (SELECT value FROM json_each(?))
          AND p.agent_id IS NOT ?
      `).run(key, name, JSON.stringify(declarations), restoreAgentId ?? null);
    }
    // Never overwrite a newer explicit preference already present in agent_skills.
    db.prepare(`
      INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
      SELECT agent_id, ?, 1, 1 FROM uninstalled_skill_choices
      WHERE skill_name = ? AND choice = 'enable' AND agent_id IS NOT ?
    `).run(key, name, restoreAgentId ?? null);
    db.prepare(`
      INSERT OR IGNORE INTO legacy_skill_resets (agent_id, setting_key)
      SELECT agent_id, ? FROM uninstalled_skill_choices
      WHERE skill_name = ? AND choice = 'reset' AND agent_id IS NOT ?
    `).run(key, name, restoreAgentId ?? null);
    if (restoreAgentId) {
      db.prepare(`
        INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
        VALUES (?, ?, 1, 1)
        ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = 1, preference_locked = 1
      `).run(restoreAgentId, key);
    }
    db.prepare('DELETE FROM uninstalled_skill_choices WHERE skill_name = ?').run(name);
    db.prepare('DELETE FROM uninstalled_pending_skill_disables WHERE package_name = ?').run(name);
    db.prepare('DELETE FROM uninstalled_skill_disables WHERE skill_name = ?').run(name);
    db.prepare('DELETE FROM cloud_skill_uninstalls WHERE skill_name = ?').run(name);
  } else {
    // Package is now installed with an unknown/non-expert type: clear the
    // uninstalled gate so auto-updates can run, while retaining archived
    // preferences until type === 'expert' allows safe backfill.
    db.prepare('UPDATE cloud_skill_uninstalls SET pending_backfill = 1 WHERE skill_name = ?').run(name);
  }
}

// Snapshot only keys owned by this package, before deleting its switches.
export function removeCloudSkill(
  skillName: string,
  keys: ReadonlySet<string>,
  pending?: {
    targetId: string;
    settingKey: string;
    names: readonly string[];
    explicitKeys: readonly string[];
    complete?: boolean;
  },
): void {
  const db = getDb();
  // Every committed skill uninstall preserves all legacy observations, not
  // only a pending target, before the transaction mutates skill rows.
  flushObservedLegacyDeclarations(db);
  const current = getCloudSkill(skillName);
  const explicitKeys = pending?.explicitKeys ?? [...keys];
  const explicitKeySet = new Set(explicitKeys);
  const explicitKeysJson = JSON.stringify(explicitKeys);
  const resetSettingKey = pending?.settingKey ?? (current ? cloudSkillSettingKey(current) : null);

  if (hasPendingSkillBackfill(skillName)) {
    // Keep unconsumed archives across a second uninstall before backfill;
    // only drop stale grants/resets for agents with a newer explicit disable.
    db.prepare(`
      DELETE FROM uninstalled_skill_choices
      WHERE skill_name = ? AND agent_id IN (
        SELECT agent_id FROM agent_skills
        WHERE skill_name IN (SELECT value FROM json_each(?))
          AND preference_locked = 1 AND enabled = 0
      )
    `).run(skillName, explicitKeysJson);
  } else {
    db.prepare('DELETE FROM uninstalled_skill_choices WHERE skill_name = ?').run(skillName);
    db.prepare('DELETE FROM uninstalled_pending_skill_disables WHERE package_name = ?').run(skillName);
  }

  // Preserve explicit cloud grants and active legacy resets before clearing switches.
  db.prepare(`
    INSERT OR REPLACE INTO uninstalled_skill_choices (skill_name, agent_id, choice)
    SELECT ?, agent_id, 'enable' FROM agent_skills
    WHERE skill_name IN (SELECT value FROM json_each(?))
      AND preference_locked = 1 AND enabled = 1
  `).run(skillName, explicitKeysJson);
  if (resetSettingKey) {
    db.prepare(`
      INSERT OR IGNORE INTO uninstalled_skill_choices (skill_name, agent_id, choice)
      SELECT ?, r.agent_id, 'reset' FROM legacy_skill_resets r
      WHERE r.setting_key = ?
        AND NOT EXISTS (SELECT 1 FROM agent_skills a
          WHERE a.agent_id = r.agent_id AND a.skill_name IN (SELECT value FROM json_each(?))
            AND a.preference_locked = 1)
    `).run(skillName, resetSettingKey, explicitKeysJson);
  }

  db.prepare(`
    INSERT OR IGNORE INTO uninstalled_skill_disables (skill_name, agent_id)
    SELECT ?, a.agent_id FROM agent_skills a
    WHERE a.skill_name IN (SELECT value FROM json_each(?)) AND a.enabled = 0
      AND (a.preference_locked = 1 OR (
        NOT EXISTS (SELECT 1 FROM legacy_skill_resets r
          WHERE r.agent_id = a.agent_id AND r.setting_key = ?)
        AND NOT EXISTS (SELECT 1 FROM agent_skills e
          WHERE e.agent_id = a.agent_id AND e.skill_name IN (SELECT value FROM json_each(?))
            AND e.preference_locked = 1 AND e.enabled = 1)
      ))
  `).run(skillName, explicitKeysJson, resetSettingKey, explicitKeysJson);
  const aliasKeys = [...keys].filter(key => !explicitKeySet.has(key));
  if (aliasKeys.length) {
    db.prepare(`
      INSERT OR IGNORE INTO uninstalled_skill_disables (skill_name, agent_id)
      SELECT ?, a.agent_id FROM agent_skills a
      WHERE a.skill_name IN (SELECT value FROM json_each(?))
        AND a.enabled = 0 AND a.preference_locked = 0
        AND NOT EXISTS (SELECT 1 FROM legacy_skill_resets r
          WHERE r.agent_id = a.agent_id AND r.setting_key = ?)
        AND NOT EXISTS (SELECT 1 FROM agent_skills e
          WHERE e.agent_id = a.agent_id AND e.skill_name IN (SELECT value FROM json_each(?))
            AND e.preference_locked = 1 AND e.enabled = 1)
    `).run(skillName, JSON.stringify(aliasKeys), resetSettingKey, explicitKeysJson);
  }

  let archivedTargetId: string | null = null;
  if (pending) {
    const namesJson = JSON.stringify(pending.names);
    db.prepare(`
      INSERT OR IGNORE INTO uninstalled_skill_disables (skill_name, agent_id)
      SELECT ?, disables.agent_id FROM (
        SELECT p.agent_id FROM pending_skill_disables p
        WHERE p.target_id = ? AND (
          p.skill_name IN (SELECT value FROM json_each(?))
          OR EXISTS (SELECT 1 FROM legacy_installation_declarations d
            WHERE d.target_id = p.target_id AND d.skill_name = p.skill_name)
        )
        UNION
        SELECT a.agent_id FROM agent_skills a
        JOIN legacy_installation_declarations d ON d.target_id = ? AND d.skill_name = a.skill_name
        WHERE a.enabled = 0 AND a.preference_locked = 0
      ) AS disables
      WHERE NOT EXISTS (SELECT 1 FROM legacy_skill_resets r
          WHERE r.agent_id = disables.agent_id AND r.setting_key = ?)
        AND NOT EXISTS (SELECT 1 FROM agent_skills a
          WHERE a.agent_id = disables.agent_id AND a.skill_name IN (SELECT value FROM json_each(?))
            AND a.preference_locked = 1 AND a.enabled = 1)
    `).run(skillName, pending.targetId, namesJson, pending.targetId, pending.settingKey, explicitKeysJson);
    if (!pending.complete) {
      const archived = db.prepare(`
        INSERT OR IGNORE INTO uninstalled_pending_skill_disables (package_name, target_id, skill_name, agent_id)
        SELECT ?, p.target_id, p.skill_name, p.agent_id FROM pending_skill_disables p
        WHERE p.target_id = ?
          AND p.skill_name NOT IN (SELECT value FROM json_each(?))
          AND NOT EXISTS (SELECT 1 FROM legacy_installation_declarations d
            WHERE d.target_id = p.target_id AND d.skill_name = p.skill_name)
          AND NOT EXISTS (SELECT 1 FROM legacy_skill_resets r
            WHERE r.agent_id = p.agent_id AND r.setting_key = ?)
          AND NOT EXISTS (SELECT 1 FROM agent_skills a
            WHERE a.agent_id = p.agent_id AND a.skill_name IN (SELECT value FROM json_each(?))
              AND a.preference_locked = 1 AND a.enabled = 1)
      `).run(skillName, pending.targetId, namesJson, pending.settingKey, explicitKeysJson);
      if (archived.changes > 0) archivedTargetId = pending.targetId;
    }
    db.prepare('DELETE FROM pending_skill_disables WHERE target_id = ?').run(pending.targetId);
    db.prepare('DELETE FROM legacy_installation_declarations WHERE target_id = ?').run(pending.targetId);
  }
  db.prepare(`
    INSERT OR REPLACE INTO cloud_skill_uninstalls (skill_name, legacy_package, target_id, skill_type, pending_backfill)
    SELECT skill_name, legacy_package OR setting_key IS NULL, ?, type, 0 FROM cloud_skills WHERE skill_name = ?
  `).run(archivedTargetId, skillName);
  db.prepare(`DELETE FROM legacy_skill_resets WHERE setting_key =
    (SELECT COALESCE(setting_key, 'cloud:legacy:' || skill_name) FROM cloud_skills WHERE skill_name = ?)`).run(skillName);
  db.prepare('DELETE FROM cloud_skills WHERE skill_name = ?').run(skillName);
}

// Keep the split even if the local file later disappears. Its old bare-name
// setting must never become a grant for the package.
export function separateCloudSkillSetting(name: string, aliases: readonly string[], shared: boolean, key = `cloud:${randomUUID()}`): string {
  const db = getDb();
  return db.transaction(() => {
    const current = getCloudSkill(name);
    if (!current) throw new Error('Cloud skill no longer installed');
    if (current.settingKey !== name) return current.settingKey;
    db.prepare('UPDATE cloud_skills SET setting_key = ?, legacy_package = 1 WHERE skill_name = ?').run(key, name);
    // Old installations have no source information. Preserve a possible
    // explicit disable, but never copy an ambiguous grant to an expert.
    const copyDisabled = db.prepare(`
      INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled)
      SELECT agent_id, ?, 0 FROM agent_skills WHERE skill_name = ? AND enabled = 0 AND preference_locked = 0
    `);
    // Split only during an explicit change. Preserve opt-outs for the
    // other agents before the new key becomes visible.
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
        INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
        SELECT agent_id, ?, enabled, preference_locked FROM agent_skills WHERE skill_name = ?
      `).run(key, name);
      db.prepare('DELETE FROM agent_skills WHERE skill_name = ?').run(name);
    }
    return key;
  }).immediate();
}
