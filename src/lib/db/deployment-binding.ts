import path from 'node:path';
import type Database from 'better-sqlite3';
import { loadDeploymentConfig } from '../deployment-config';
import { clearObservedLegacyDeclarations } from './legacy-observations';

export const DEPLOYMENT_BINDING_KEY = 'deployment.binding.v1';

export interface DeploymentBinding {
  deploymentId: string;
  configFingerprint: string;
}

function parseStoredBinding(value: string | undefined): DeploymentBinding | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<DeploymentBinding>;
    if (typeof parsed.deploymentId !== 'string' || typeof parsed.configFingerprint !== 'string') {
      return null;
    }
    return {
      deploymentId: parsed.deploymentId,
      configFingerprint: parsed.configFingerprint,
    };
  } catch {
    return null;
  }
}

function isSameBinding(left: DeploymentBinding | null, right: DeploymentBinding): boolean {
  return left?.deploymentId === right.deploymentId
    && left.configFingerprint === right.configFingerprint;
}

export function ensureDeploymentBinding(
  db: Database.Database,
  binding: DeploymentBinding,
): boolean {
  const existingRow = db.prepare('SELECT value FROM settings WHERE key = ?').get(
    DEPLOYMENT_BINDING_KEY,
  ) as { value: string } | undefined;
  const existing = parseStoredBinding(existingRow?.value);
  if (isSameBinding(existing, binding)) return false;

  const migrate = db.transaction(() => {
    const globalProvider = db.prepare(
      "SELECT value FROM settings WHERE key = 'global_default_model_provider'",
    ).get() as { value: string } | undefined;
    const builtinProvider = globalProvider
      ? db.prepare('SELECT is_builtin FROM api_providers WHERE id = ?').get(globalProvider.value) as { is_builtin: number } | undefined
      : undefined;

    db.exec(`
      DELETE FROM last_conversation_config
      WHERE agent_id IN (
        SELECT agent_id FROM agent_configs
        UNION SELECT agent_id FROM agent_states
        UNION SELECT agent_id FROM agent_skills
      );
      DELETE FROM provider_models
      WHERE provider_id IN (SELECT id FROM api_providers WHERE is_builtin = 1);
      DELETE FROM api_providers WHERE is_builtin = 1;
      DELETE FROM provider_presets;
      DELETE FROM scenes;
      DELETE FROM uninstalled_pending_skill_disables;
      DELETE FROM uninstalled_skill_choices;
      DELETE FROM uninstalled_skill_disables;
      DELETE FROM cloud_skill_versions;
      DELETE FROM cloud_skill_uninstalls;
      DELETE FROM cloud_skills;
      DELETE FROM legacy_skill_resets;
      DELETE FROM legacy_installation_declarations;
      DELETE FROM pending_skill_disables;
      DELETE FROM agent_skills;
      DELETE FROM agent_states;
      DELETE FROM agent_configs;
    `);

    if (builtinProvider?.is_builtin === 1) {
      db.prepare(`
        DELETE FROM settings
        WHERE key IN (
          'global_default_model_provider',
          'global_default_model_selection_id',
          'global_default_model'
        )
      `).run();
    }

    db.prepare(`
      INSERT INTO settings (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(DEPLOYMENT_BINDING_KEY, JSON.stringify(binding));
  });

  migrate();
  clearObservedLegacyDeclarations(db);
  return true;
}

function validateLaunchBinding(env: NodeJS.ProcessEnv): DeploymentBinding {
  const deploymentId = env.ZERONE_DEPLOYMENT_ID;
  const configFingerprint = env.ZERONE_DEPLOYMENT_FINGERPRINT;
  if (
    typeof deploymentId !== 'string'
    || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(deploymentId)
    || typeof configFingerprint !== 'string'
    || !/^[a-f0-9]{64}$/.test(configFingerprint)
  ) {
    throw new Error('Packaged Zerone server is missing valid deployment binding metadata');
  }
  return { deploymentId, configFingerprint };
}

export function resolveServerDeploymentBinding(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): DeploymentBinding | null {
  if (env.ZERONE === '1') {
    return validateLaunchBinding(env);
  }

  if (env.NODE_ENV === 'development') {
    const config = loadDeploymentConfig(path.join(cwd, 'config', 'deployment.yaml'), {
      packaged: false,
    });
    return {
      deploymentId: config.id,
      configFingerprint: config.fingerprint,
    };
  }

  return null;
}
