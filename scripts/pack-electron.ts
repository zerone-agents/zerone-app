import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseDocument, stringify } from 'yaml';
import { selectDeploymentConfig } from '../src/lib/deployment-pack-config';
import type { DeploymentUpdates } from '../src/lib/deployment-config';
import { ensureMacUpdateManifest } from './mac-update-manifest';

const require = createRequire(import.meta.url);

export function parsePackArguments(args: string[]): {
  deploymentId: string;
  builderArgs: string[];
} {
  let deploymentId: string | undefined;
  const builderArgs: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument !== '--deployment') {
      builderArgs.push(argument);
      continue;
    }

    if (deploymentId !== undefined) {
      throw new Error('--deployment may only be provided once');
    }
    const value = args[index + 1];
    if (!value || value.startsWith('-')) {
      throw new Error('--deployment requires a value');
    }
    deploymentId = value;
    index += 1;
  }

  return { deploymentId: deploymentId ?? 'zerone-cloud', builderArgs };
}

interface PackCommand {
  command: string;
  args: string[];
}

/** Default macOS packages to the host architecture; Windows pins x64 (the only built binding). */
export function defaultPreviewPackArchitecture(enabled: boolean, platform: NodeJS.Platform, arch: string, args: string[]): string[] {
  if (enabled && platform === 'win32') {
    if (arch !== 'x64' || args.includes('--x64')) return args;
    return [...args, '--x64'];
  }
  if (!enabled || platform !== 'darwin' || !['x64', 'arm64'].includes(arch)) return args;
  const hasArch = args.some(arg => ['--x64', '--arm64', '--ia32', '--armv7l', '--universal'].includes(arg));
  return hasArch ? args : [...args, `--${arch}`];
}

/** The experimental native addon is built only for the current host. */
export function assertPreviewPackTarget(enabled: boolean, platform: NodeJS.Platform, arch: string, args: string[]): void {
  if (!enabled) return;
  const targets = new Set<NodeJS.Platform>();
  for (const arg of args) {
    if (/^(?:--mac(?:=|$)|-m$)/.test(arg)) targets.add('darwin');
    if (/^(?:--win(?:=|$)|--windows(?:=|$)|-w$)/.test(arg)) targets.add('win32');
    if (/^(?:--linux(?:=|$)|-l$)/.test(arg)) targets.add('linux');
  }
  if ((platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') || targets.size > 1 || (targets.size === 1 && !targets.has(platform))) {
    throw new Error('Experimental preview is unavailable for the requested packaging platform');
  }
  const arches = args.filter(arg => ['--x64', '--arm64', '--ia32', '--armv7l', '--universal'].includes(arg));
  if (platform === 'win32') {
    // The Windows addon is built for the x64 host only; electron-builder defaults match.
    if (arch !== 'x64' || arches.length > 1 || (arches.length === 1 && arches[0] !== '--x64')) {
      throw new Error('Experimental preview on Windows requires the x64 native packaging architecture');
    }
    return;
  }
  // The base macOS builder configuration includes both architectures by default.
  if ((platform === 'darwin' && arches.length !== 1) || arches.length > 1 || (arches.length === 1 && arches[0] !== `--${arch}`) || !['x64', 'arm64'].includes(arch)) {
    throw new Error('Experimental preview requires a matching native packaging architecture');
  }
}

export function resolveNodeExecutable({
  execPath,
  npmNodeExecPath,
}: {
  execPath: string;
  npmNodeExecPath?: string;
}): string {
  return npmNodeExecPath || execPath;
}

export function resolvePackCommands({
  projectDir,
  nodeExecutable = resolveNodeExecutable({
    execPath: process.execPath,
    npmNodeExecPath: process.env.npm_node_execpath,
  }),
  npmExecPath = process.env.npm_execpath,
}: {
  projectDir: string;
  nodeExecutable?: string;
  npmExecPath?: string;
}): { build: PackCommand; builder: PackCommand } {
  if (!npmExecPath) {
    throw new Error('npm_execpath is unavailable; run this command through npm');
  }
  return {
    build: { command: nodeExecutable, args: [npmExecPath, 'run', 'electron:build'] },
    builder: {
      command: nodeExecutable,
      args: [require.resolve('electron-builder/out/cli/cli.js', { paths: [projectDir] })],
    },
  };
}

function run(command: PackCommand, extraArgs: string[], projectDir: string): void {
  const result = spawnSync(command.command, [...command.args, ...extraArgs], {
    cwd: projectDir,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command.command} exited with status ${result.status ?? 'unknown'}`);
  }
}

export function createBuilderConfig({
  projectDir,
  deploymentPath,
  deploymentId,
  updates,
  outputPath,
}: {
  projectDir: string;
  deploymentPath: string;
  deploymentId: string;
  updates: DeploymentUpdates;
  outputPath: string;
}): void {
  const basePath = path.join(projectDir, 'electron-builder.yml');
  const document = parseDocument(readFileSync(basePath, 'utf8'));
  if (document.errors.length > 0) {
    throw document.errors[0];
  }
  const config = document.toJS() as {
    directories?: { output?: string };
    extraResources?: Array<Record<string, unknown>>;
    publish?: unknown;
  };
  config.directories = { ...config.directories, output: `release/${deploymentId}` };
  if (updates.enabled) {
    config.publish = { provider: 'generic', url: updates.baseUrl };
  } else {
    delete config.publish;
  }
  config.extraResources = [
    { from: deploymentPath, to: 'deployment.yaml' },
    ...(config.extraResources ?? []),
  ];
  writeFileSync(outputPath, stringify(config));
}

export function main(args = process.argv.slice(2), projectDir = process.cwd()): void {
  const { deploymentId, builderArgs: requestedBuilderArgs } = parsePackArguments(args);
  const previewEnabled = process.env.NEXT_PUBLIC_UNIFIED_PREVIEW
    ?? (process.platform === 'darwin' || process.platform === 'win32' ? '1' : '0');
  const builderArgs = defaultPreviewPackArchitecture(previewEnabled === '1', process.platform, process.arch, requestedBuilderArgs);
  assertPreviewPackTarget(previewEnabled === '1', process.platform, process.arch, builderArgs);
  const selected = selectDeploymentConfig({ deploymentId, projectDir });
  const commands = resolvePackCommands({ projectDir });
  const temporaryDir = mkdtempSync(path.join(os.tmpdir(), 'zerone-electron-pack-'));
  const builderConfigPath = path.join(temporaryDir, 'electron-builder.yml');

  try {
    createBuilderConfig({
      projectDir,
      deploymentPath: selected.sourcePath,
      deploymentId: selected.config.id,
      updates: selected.config.updates,
      outputPath: builderConfigPath,
    });
    console.log(`Packaging deployment ${selected.config.id} (${selected.config.name})`);
    run(commands.build, [], projectDir);
    run(commands.builder, [...builderArgs, '--config', builderConfigPath], projectDir);
    ensureMacUpdateManifest(path.join(projectDir, 'release', deploymentId));
  } finally {
    rmSync(temporaryDir, { recursive: true, force: true });
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
