import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { selectDeploymentConfig } from '../../lib/deployment-pack-config';

const VALID_YAML = `
schemaVersion: 1
deployment:
  id: private-ayu
  name: 心愈
  hubUrl: https://console.currantmind.cn/
  updates:
    enabled: false
  auth:
    mode: builtin
`;

function createProject(config = VALID_YAML, filename = 'private-ayu.yaml') {
  const projectDir = mkdtempSync(path.join(os.tmpdir(), 'zerone-pack-config-'));
  const configDir = path.join(projectDir, 'config', 'deployments');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path.join(configDir, filename), config);
  return projectDir;
}

describe('deployment pack config selection', () => {
  it('selects and validates a packaged deployment by ID', () => {
    const selected = selectDeploymentConfig({
      deploymentId: 'private-ayu',
      projectDir: createProject(),
    });

    assert.equal(selected.config.id, 'private-ayu');
    assert.equal(selected.config.name, '心愈');
    assert.equal(selected.config.hubUrl, 'https://console.currantmind.cn');
    assert.equal(path.basename(selected.sourcePath), 'private-ayu.yaml');
  });

  it('rejects missing, malformed, and unknown deployment IDs', () => {
    const projectDir = createProject();

    for (const deploymentId of ['', '../private-ayu', 'Private_Ayu', 'unknown']) {
      assert.throws(
        () => selectDeploymentConfig({ deploymentId, projectDir }),
        /deployment/i,
      );
    }
  });

  it('rejects a filename/content ID mismatch', () => {
    const projectDir = createProject(VALID_YAML.replace('id: private-ayu', 'id: another-id'));

    assert.throws(
      () => selectDeploymentConfig({ deploymentId: 'private-ayu', projectDir }),
      /does not match/i,
    );
  });
});
