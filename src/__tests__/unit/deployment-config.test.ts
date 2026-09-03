import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DeploymentConfigError,
  loadDeploymentConfig,
  parseDeploymentConfig,
} from '../../lib/deployment-config';

const BUILTIN_YAML = `
schemaVersion: 1
deployment:
  id: acme-private
  name: Acme Private
  hubUrl: https://hub.acme.example/
  updates:
    enabled: false
  auth:
    mode: builtin
`;

const CASDOOR_YAML = `
schemaVersion: 1
deployment:
  id: zerone-cloud
  name: Zerone Cloud
  hubUrl: https://console.zerone.life
  updates:
    enabled: true
    url: https://zerone-agent.oss-accelerate.aliyuncs.com/updates/
  auth:
    mode: casdoor
    url: https://oauth.zerone.life/
    tenant: default-tenant
`;

function parse(source: string, packaged = true) {
  return parseDeploymentConfig(source, {
    sourcePath: '/test/deployment.yaml',
    packaged,
  });
}

function assertConfigError(
  source: string,
  code: DeploymentConfigError['code'],
  packaged = true,
) {
  assert.throws(
    () => parse(source, packaged),
    (error: unknown) => error instanceof DeploymentConfigError && error.code === code,
  );
}

describe('deployment config', () => {
  it('normalizes builtin deployments and derives auth from the Hub URL', () => {
    const config = parse(BUILTIN_YAML);

    assert.deepEqual(config.auth, {
      mode: 'builtin',
      baseUrl: 'https://hub.acme.example',
    });
    assert.equal(config.hubUrl, 'https://hub.acme.example');
    assert.deepEqual(config.updates, { enabled: false });
    assert.match(config.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(config.sourcePath, '/test/deployment.yaml');
  });

  it('normalizes Casdoor deployments and includes tenant in the fingerprint', () => {
    const config = parse(CASDOOR_YAML);
    const changedTenant = parse(CASDOOR_YAML.replace('default-tenant', 'other-tenant'));

    assert.deepEqual(config.auth, {
      mode: 'casdoor',
      baseUrl: 'https://oauth.zerone.life',
      tenant: 'default-tenant',
    });
    assert.deepEqual(config.updates, {
      enabled: true,
      baseUrl: 'https://zerone-agent.oss-accelerate.aliyuncs.com/updates',
    });
    assert.notEqual(config.fingerprint, changedTenant.fingerprint);
    assert.equal(config.fingerprint, parse(CASDOOR_YAML).fingerprint);
  });

  it('rejects unknown keys and mode-specific fields', () => {
    assertConfigError(BUILTIN_YAML.replace('mode: builtin', 'mode: builtin\n    url: https://oauth.example'), 'invalid_schema');
    assertConfigError(CASDOOR_YAML.replace('tenant: default-tenant', 'tenant: default-tenant\n    extra: true'), 'invalid_schema');
  });

  it('rejects unsupported schemas, invalid IDs, and blank or long names', () => {
    assertConfigError(BUILTIN_YAML.replace('schemaVersion: 1', 'schemaVersion: 2'), 'unsupported_schema');
    assertConfigError(BUILTIN_YAML.replace('id: acme-private', 'id: Acme_private'), 'invalid_schema');
    assertConfigError(BUILTIN_YAML.replace('name: Acme Private', "name: ''"), 'invalid_schema');
    assertConfigError(BUILTIN_YAML.replace('name: Acme Private', `name: ${'界'.repeat(81)}`), 'invalid_schema');
  });

  it('rejects credentials, query, fragment, and non-root URL paths', () => {
    for (const url of [
      'https://user:pass@hub.example',
      'https://hub.example/path',
      'https://hub.example?tenant=a',
      'https://hub.example#fragment',
    ]) {
      assertConfigError(BUILTIN_YAML.replace('https://hub.acme.example/', url), 'invalid_url');
    }
  });

  it('requires HTTPS when packaged', () => {
    assertConfigError(BUILTIN_YAML.replace('https://hub.acme.example/', 'http://localhost:8080'), 'insecure_url');
  });

  it('allows development HTTP only for loopback hosts', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      const config = parse(BUILTIN_YAML.replace('https://hub.acme.example/', `http://${host}:8080`), false);
      assert.equal(config.auth.mode, 'builtin');
    }

    assertConfigError(
      BUILTIN_YAML.replace('https://hub.acme.example/', 'http://192.168.1.8:8080'),
      'insecure_url',
      false,
    );
  });

  it('loads a config file and reports missing files without fallback', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'zerone-deployment-'));
    const configPath = path.join(dir, 'deployment.yaml');
    writeFileSync(configPath, BUILTIN_YAML);

    assert.equal(loadDeploymentConfig(configPath, { packaged: true }).id, 'acme-private');
    assert.throws(
      () => loadDeploymentConfig(path.join(dir, 'missing.yaml'), { packaged: true }),
      (error: unknown) => error instanceof DeploymentConfigError && error.code === 'file_unavailable',
    );
  });
});
