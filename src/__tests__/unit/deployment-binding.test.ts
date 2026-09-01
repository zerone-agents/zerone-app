import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { describe, it } from 'node:test';
import {
  DEPLOYMENT_BINDING_KEY,
  ensureDeploymentBinding,
  resolveServerDeploymentBinding,
  type DeploymentBinding,
} from '../../lib/db/deployment-binding';
import { initDb } from '../../lib/db/migrations';

const FIRST: DeploymentBinding = {
  deploymentId: 'zerone-cloud',
  configFingerprint: 'a'.repeat(64),
};
const SECOND: DeploymentBinding = {
  deploymentId: 'acme-private',
  configFingerprint: 'b'.repeat(64),
};

function createDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initDb(db);
  return db;
}

function count(db: Database.Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
}

function readSetting(db: Database.Database, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

function seedRemoteAndLocalData(db: Database.Database, defaultProvider = 'builtin-provider'): void {
  db.prepare("INSERT INTO provider_presets (key, name, protocol, auth_style, synced_at) VALUES ('remote', 'Remote', 'openai', 'api_key', 'now')").run();
  db.prepare("INSERT INTO scenes (id, title, synced_at) VALUES ('scene-1', 'Remote scene', 'now')").run();
  db.prepare("INSERT INTO agent_configs (agent_id, config_json) VALUES ('agent-1', '{}')").run();
  db.prepare("INSERT INTO agent_states (agent_id, is_active) VALUES ('agent-1', 1)").run();
  db.prepare("INSERT INTO agent_skills (agent_id, skill_name) VALUES ('agent-1', 'installed-skill')").run();
  db.prepare("INSERT INTO api_providers (id, name, base_url, api_key, is_builtin) VALUES ('builtin-provider', 'Builtin', 'https://old.example', 'old-secret', 1)").run();
  db.prepare("INSERT INTO api_providers (id, name, is_builtin) VALUES ('user-provider', 'User', 0)").run();
  db.prepare("INSERT INTO provider_models (id, provider_id, model_id) VALUES ('builtin-model', 'builtin-provider', 'old-model')").run();
  db.prepare("INSERT INTO provider_models (id, provider_id, model_id) VALUES ('user-model', 'user-provider', 'model-a')").run();
  db.prepare("INSERT INTO chat_sessions (id, title) VALUES ('chat-1', 'Keep me')").run();
  db.prepare("INSERT INTO messages (id, session_id, role, content) VALUES ('message-1', 'chat-1', 'user', 'hello')").run();
  db.prepare(`
    INSERT INTO last_conversation_config (
      id, agent_id, provider_id, model_selection_id, model
    ) VALUES (1, 'agent-1', ?, 'selection-a', 'model-a')
  `).run(defaultProvider);
  db.prepare("INSERT INTO settings (key, value) VALUES ('global_default_model_provider', ?)").run(defaultProvider);
  db.prepare("INSERT INTO settings (key, value) VALUES ('global_default_model', 'model-a')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('global_default_model_selection_id', 'selection-a')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('theme', 'dark')").run();
}

describe('deployment binding migration', () => {
  it('clears only approved remote-origin data on first binding', () => {
    const db = createDb();
    seedRemoteAndLocalData(db);

    assert.equal(ensureDeploymentBinding(db, FIRST), true);

    for (const table of ['provider_presets', 'scenes', 'agent_configs', 'agent_states', 'agent_skills', 'last_conversation_config']) {
      assert.equal(count(db, table), 0, table);
    }
    assert.equal(count(db, 'chat_sessions'), 1);
    assert.equal(count(db, 'messages'), 1);
    assert.equal(count(db, 'api_providers'), 1);
    assert.equal(count(db, 'provider_models'), 1);
    const staleBuiltinRows = db.prepare(
      "SELECT COUNT(*) AS count FROM api_providers WHERE api_key = 'old-secret' OR base_url = 'https://old.example'",
    ).get() as { count: number };
    assert.equal(staleBuiltinRows.count, 0);
    assert.equal(readSetting(db, 'theme'), 'dark');
    assert.equal(readSetting(db, 'global_default_model_provider'), undefined);
    assert.deepEqual(JSON.parse(readSetting(db, DEPLOYMENT_BINDING_KEY)!), FIRST);
    db.close();
  });

  it('does not mutate caches when the binding matches', () => {
    const db = createDb();
    ensureDeploymentBinding(db, FIRST);
    seedRemoteAndLocalData(db, 'user-provider');

    assert.equal(ensureDeploymentBinding(db, FIRST), false);
    assert.equal(count(db, 'provider_presets'), 1);
    assert.equal(count(db, 'scenes'), 1);
    assert.equal(count(db, 'agent_configs'), 1);
    db.close();
  });

  it('preserves a user-created provider default when the binding changes', () => {
    const db = createDb();
    ensureDeploymentBinding(db, FIRST);
    seedRemoteAndLocalData(db, 'user-provider');

    assert.equal(ensureDeploymentBinding(db, SECOND), true);
    assert.equal(readSetting(db, 'global_default_model_provider'), 'user-provider');
    assert.equal(readSetting(db, 'global_default_model'), 'model-a');
    assert.equal(readSetting(db, 'global_default_model_selection_id'), 'selection-a');
    db.close();
  });

  it('rolls back cache clearing and marker changes when the reset fails', () => {
    const db = createDb();
    ensureDeploymentBinding(db, FIRST);
    seedRemoteAndLocalData(db);
    db.exec(`
      CREATE TRIGGER reject_scene_reset BEFORE DELETE ON scenes
      BEGIN
        SELECT RAISE(ABORT, 'reset rejected');
      END;
    `);

    assert.throws(() => ensureDeploymentBinding(db, SECOND), /reset rejected/);
    assert.equal(count(db, 'provider_presets'), 1);
    assert.equal(count(db, 'scenes'), 1);
    assert.equal(count(db, 'agent_configs'), 1);
    assert.deepEqual(JSON.parse(readSetting(db, DEPLOYMENT_BINDING_KEY)!), FIRST);
    db.close();
  });

  it('requires complete packaged launch metadata and ignores endpoint variables', () => {
    assert.deepEqual(resolveServerDeploymentBinding({
      NODE_ENV: 'production',
      ZERONE: '1',
      ZERONE_DEPLOYMENT_ID: FIRST.deploymentId,
      ZERONE_DEPLOYMENT_FINGERPRINT: FIRST.configFingerprint,
      AGENTS_API_URL: 'https://ignored.example',
    }), FIRST);

    assert.throws(
      () => resolveServerDeploymentBinding({ NODE_ENV: 'production', ZERONE: '1' }),
      /deployment binding metadata/i,
    );
  });

  it('skips binding outside a Zerone server process or Next development', () => {
    assert.equal(resolveServerDeploymentBinding({ NODE_ENV: 'test' }), null);
  });
});
