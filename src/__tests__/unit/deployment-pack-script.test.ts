import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseDocument } from 'yaml';
import { createBuilderConfig, parsePackArguments } from '../../../scripts/pack-electron';

const root = process.cwd();

describe('deployment-aware Electron packaging', () => {
  it('defaults to Zerone Cloud and forwards builder arguments', () => {
    assert.deepEqual(
      parsePackArguments(['--deployment', 'private-ayu', '--mac', '--arm64']),
      { deploymentId: 'private-ayu', builderArgs: ['--mac', '--arm64'] },
    );
    assert.deepEqual(
      parsePackArguments(['--mac']),
      { deploymentId: 'zerone-cloud', builderArgs: ['--mac'] },
    );
    assert.throws(() => parsePackArguments(['--deployment']), /requires a value/);
    assert.throws(
      () => parsePackArguments(['--deployment', 'private-ayu', '--deployment', 'zerone-cloud']),
      /only be provided once/,
    );
  });

  it('routes every package command through the deployment-aware wrapper', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

    for (const name of ['electron:pack', 'electron:pack:mac', 'electron:pack:win', 'electron:pack:linux']) {
      assert.match(pkg.scripts[name], /scripts\/pack-electron\.ts/);
      assert.doesNotMatch(pkg.scripts[name], /electron-builder/);
    }
  });

  it('does not hard-code a deployment source in the base builder config', () => {
    const builder = parseDocument(
      readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'),
    ).toJS() as { extraResources?: Array<{ from?: string; to?: string }> };

    assert.equal(
      builder.extraResources?.some((resource) => resource.to === 'deployment.yaml'),
      false,
    );
  });

  it('generates a temporary builder config containing only the selected deployment', () => {
    const temporaryDir = mkdtempSync(path.join(os.tmpdir(), 'zerone-builder-config-'));
    const outputPath = path.join(temporaryDir, 'electron-builder.yml');
    const deploymentPath = path.join(root, 'config', 'deployments', 'private-ayu.yaml');

    createBuilderConfig({ projectDir: root, deploymentPath, outputPath });

    const generated = parseDocument(readFileSync(outputPath, 'utf8')).toJS() as {
      extraResources: Array<{ from: string; to: string }>;
    };
    const packagedDeployments = generated.extraResources.filter(
      (resource) => resource.to === 'deployment.yaml',
    );
    assert.deepEqual(packagedDeployments, [{ from: deploymentPath, to: 'deployment.yaml' }]);
  });
});
