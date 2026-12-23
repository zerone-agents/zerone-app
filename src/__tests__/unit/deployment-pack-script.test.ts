import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseDocument } from 'yaml';
import {
  createBuilderConfig,
  parsePackArguments,
  resolvePackCommands,
  assertPreviewPackTarget,
  defaultPreviewPackArchitecture,
} from '../../../scripts/pack-electron';

const root = process.cwd();

describe('deployment-aware Electron packaging', () => {
  it('defaults macOS preview packages to the current native architecture', () => {
    assert.deepEqual(defaultPreviewPackArchitecture(true, 'darwin', 'arm64', ['--mac']), ['--mac', '--arm64']);
    assert.deepEqual(defaultPreviewPackArchitecture(true, 'darwin', 'x64', []), ['--x64']);
    assert.deepEqual(defaultPreviewPackArchitecture(true, 'darwin', 'arm64', ['--mac', '--x64']), ['--mac', '--x64']);
    assert.deepEqual(defaultPreviewPackArchitecture(false, 'darwin', 'arm64', ['--mac']), ['--mac']);
    assert.deepEqual(defaultPreviewPackArchitecture(true, 'linux', 'x64', ['--linux']), ['--linux']);
    assert.deepEqual(defaultPreviewPackArchitecture(true, 'win32', 'x64', []), ['--x64']);
    assert.deepEqual(defaultPreviewPackArchitecture(true, 'win32', 'x64', ['--win', '--x64']), ['--win', '--x64']);
    assert.deepEqual(defaultPreviewPackArchitecture(false, 'win32', 'x64', []), []);
  });
  it('rejects experimental preview packages without a matching native target', () => {
    assert.doesNotThrow(() => assertPreviewPackTarget(false, 'darwin', 'arm64', ['--win']));
    assert.doesNotThrow(() => assertPreviewPackTarget(true, 'darwin', 'arm64', ['--mac', '--arm64']));
    assert.doesNotThrow(() => assertPreviewPackTarget(true, 'linux', 'x64', ['--linux', '--x64']));
    assert.throws(() => assertPreviewPackTarget(true, 'darwin', 'arm64', ['--win']), /platform/i);
    assert.doesNotThrow(() => assertPreviewPackTarget(true, 'win32', 'x64', ['--win']));           /* ok: x64 host, no arch flags */
    assert.doesNotThrow(() => assertPreviewPackTarget(true, 'win32', 'x64', ['--win', '--x64']));  /* ok: explicit x64 */
    assert.throws(() => assertPreviewPackTarget(true, 'win32', 'arm64', ['--win']), /x64/);
    assert.throws(() => assertPreviewPackTarget(true, 'darwin', 'arm64', ['--mac']), /arch/i);
    assert.throws(() => assertPreviewPackTarget(true, 'darwin', 'arm64', ['--mac', '--x64']), /arch/i);
    assert.throws(() => assertPreviewPackTarget(true, 'darwin', 'arm64', ['--mac', '--universal']), /arch/i);
  });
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

  it('excludes repository git metadata from packaged standalone resources', () => {
    const builder = parseDocument(
      readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'),
    ).toJS() as { extraResources?: Array<{ from?: string; filter?: string[] }> };
    const standalone = builder.extraResources?.find(
      (resource) => resource.from === '.next/standalone/',
    );

    assert.ok(standalone?.filter?.includes('!**/.git'));
    assert.ok(standalone?.filter?.includes('!**/.git/**'));
  });

  it('finalizes the mac update manifest after electron-builder writes it', () => {
    const packScript = readFileSync(path.join(root, 'scripts/pack-electron.ts'), 'utf8');
    assert.match(packScript, /ensureMacUpdateManifest/);
    assert.ok(packScript.indexOf('run(commands.builder') < packScript.indexOf('ensureMacUpdateManifest('));
  });

  it('generates a temporary builder config containing only the selected deployment', () => {
    const temporaryDir = mkdtempSync(path.join(os.tmpdir(), 'zerone-builder-config-'));
    const outputPath = path.join(temporaryDir, 'electron-builder.yml');
    const deploymentPath = path.join(root, 'config', 'deployments', 'private-ayu.yaml');

    createBuilderConfig({
      projectDir: root,
      deploymentPath,
      deploymentId: 'private-ayu',
      updates: { enabled: false },
      outputPath,
    });

    const generated = parseDocument(readFileSync(outputPath, 'utf8')).toJS() as {
      extraResources: Array<{ from: string; to: string }>;
      directories: { output: string };
      publish?: unknown;
    };
    const packagedDeployments = generated.extraResources.filter(
      (resource) => resource.to === 'deployment.yaml',
    );
    assert.deepEqual(packagedDeployments, [{ from: deploymentPath, to: 'deployment.yaml' }]);
    assert.equal(generated.directories.output, 'release/private-ayu');
    assert.equal(generated.publish, undefined);
  });

  it('keeps the public updater feed only for deployments that enable it', () => {
    const temporaryDir = mkdtempSync(path.join(os.tmpdir(), 'zerone-builder-config-'));
    const outputPath = path.join(temporaryDir, 'electron-builder.yml');

    createBuilderConfig({
      projectDir: root,
      deploymentPath: path.join(root, 'config', 'deployments', 'zerone-cloud.yaml'),
      deploymentId: 'zerone-cloud',
      updates: {
        enabled: true,
        baseUrl: 'https://zerone-agent.oss-accelerate.aliyuncs.com/updates',
      },
      outputPath,
    });

    const generated = parseDocument(readFileSync(outputPath, 'utf8')).toJS() as {
      publish: { provider: string; url: string };
    };
    assert.deepEqual(generated.publish, {
      provider: 'generic',
      url: 'https://zerone-agent.oss-accelerate.aliyuncs.com/updates',
    });
  });

  it('runs npm and electron-builder through JS entrypoints on every platform', () => {
    const commands = resolvePackCommands({
      projectDir: root,
      nodeExecutable: 'C:\\Program Files\\nodejs\\node.exe',
      npmExecPath: 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
    });

    assert.equal(commands.build.command, 'C:\\Program Files\\nodejs\\node.exe');
    assert.match(commands.build.args[0], /npm-cli\.js$/);
    assert.equal(commands.builder.command, 'C:\\Program Files\\nodejs\\node.exe');
    assert.match(commands.builder.args[0], /electron-builder[\\/]out[\\/]cli[\\/]cli\.js$/);
    assert.doesNotMatch(commands.builder.args[0], /\.cmd$/);
  });

  it('uses the npm Node executable when the wrapper itself runs under Electron', () => {
    const originalNpmNodeExecPath = process.env.npm_node_execpath;
    const originalNpmExecPath = process.env.npm_execpath;
    process.env.npm_node_execpath = '/opt/homebrew/bin/node';
    process.env.npm_execpath = '/opt/homebrew/lib/node_modules/npm/bin/npm-cli.js';

    try {
      const commands = resolvePackCommands({ projectDir: root });

      assert.equal(commands.build.command, process.env.npm_node_execpath);
      assert.equal(commands.builder.command, process.env.npm_node_execpath);
    } finally {
      if (originalNpmNodeExecPath === undefined) {
        delete process.env.npm_node_execpath;
      } else {
        process.env.npm_node_execpath = originalNpmNodeExecPath;
      }
      if (originalNpmExecPath === undefined) {
        delete process.env.npm_execpath;
      } else {
        process.env.npm_execpath = originalNpmExecPath;
      }
    }
  });
});
