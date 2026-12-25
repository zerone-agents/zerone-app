import type Database from 'better-sqlite3';

// In-process only: observations survive transaction rollbacks and are cleared
// only after a committed write or a successful deployment-binding reset.
const observedLegacyDeclarations = new WeakMap<Database.Database, Map<string, Set<string>>>();

function observedForDb(db: Database.Database): Map<string, Set<string>> {
  let map = observedLegacyDeclarations.get(db);
  if (!map) {
    map = new Map();
    observedLegacyDeclarations.set(db, map);
  }
  return map;
}

export function observeLegacyDeclarations(
  db: Database.Database,
  entries: readonly (readonly [string, string])[],
): void {
  if (!entries.length) return;
  const map = observedForDb(db);
  for (const [targetId, skillName] of entries) {
    let names = map.get(targetId);
    if (!names) {
      names = new Set();
      map.set(targetId, names);
    }
    names.add(skillName);
  }
}

export function readObservedLegacyDeclarations(
  db: Database.Database,
  targetIds?: readonly string[],
): Array<[string, string]> {
  const map = observedLegacyDeclarations.get(db);
  if (!map || !map.size) return [];
  const filter = targetIds ? new Set(targetIds) : undefined;
  const entries: Array<[string, string]> = [];
  for (const [targetId, names] of map) {
    if (filter && !filter.has(targetId)) continue;
    for (const name of names) entries.push([targetId, name]);
  }
  return entries;
}

export function clearObservedLegacyDeclarations(db: Database.Database, targetId?: string): void {
  if (targetId === undefined) observedLegacyDeclarations.delete(db);
  else observedLegacyDeclarations.get(db)?.delete(targetId);
}

export function flushObservedLegacyDeclarations(
  db: Database.Database,
  targetIds?: readonly string[],
): void {
  const entries = readObservedLegacyDeclarations(db, targetIds);
  if (!entries.length) return;
  const insert = db.prepare(`
    INSERT OR IGNORE INTO legacy_installation_declarations (target_id, skill_name) VALUES (?, ?)
  `);
  for (const [targetId, skillName] of entries) insert.run(targetId, skillName);
}
