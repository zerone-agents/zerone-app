import type Database from 'better-sqlite3';
import { generateProviderId } from '../../utils';
import type { MigrationStep } from '../types';

export const humanizeProviderIds: MigrationStep = {
  name: 'humanize-provider-ids',
  migrate(db: Database.Database) {
    const providers = db.prepare('SELECT id, name, preset_key, is_builtin FROM api_providers').all() as Array<{ id: string; name: string; preset_key: string | null; is_builtin: number }>;
    for (const p of providers) {
      const isUuid = /^[0-9a-f]{32}$/.test(p.id);
      if (!isUuid) continue;

      const newId = generateProviderId({
        name: p.name,
        preset_key: p.preset_key ?? undefined,
        is_builtin: !!p.is_builtin
      });

      const exists = db.prepare('SELECT 1 FROM api_providers WHERE id = ?').get(newId);
      if (exists && newId !== p.id) continue;

      db.transaction(() => {
        db.prepare('UPDATE api_providers SET id = ? WHERE id = ?').run(newId, p.id);
        db.prepare('UPDATE chat_sessions SET provider_id = ? WHERE provider_id = ?').run(newId, p.id);
        db.prepare('UPDATE provider_models SET provider_id = ? WHERE provider_id = ?').run(newId, p.id);
        db.prepare("UPDATE settings SET value = ? WHERE key = 'global_default_model_provider' AND value = ?").run(newId, p.id);
        db.prepare("UPDATE settings SET value = ? WHERE key = 'default_provider_id' AND value = ?").run(newId, p.id);
      })();
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_skills (
        agent_id TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (agent_id, skill_name)
      );
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_states (
        agent_id TEXT PRIMARY KEY,
        is_active INTEGER NOT NULL DEFAULT 0,
        activated_at TEXT
      );
    `);
  },
};
