import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseDocument, stringify } from 'yaml';
import { selectDeploymentConfig } from '../src/lib/deployment-pack-config';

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

function run(command: string, args: string[], projectDir: string): void {
  const result = spawnSync(command, args, {
    cwd: projectDir,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status ?? 'unknown'}`);
  }
}

export function createBuilderConfig({
  projectDir,
  deploymentPath,
  outputPath,
}: {
  projectDir: string;
  deploymentPath: string;
  outputPath: string;
}): void {
  const basePath = path.join(projectDir, 'electron-builder.yml');
  const document = parseDocument(readFileSync(basePath, 'utf8'));
  if (document.errors.length > 0) {
    throw document.errors[0];
  }
  const config = document.toJS() as {
    extraResources?: Array<Record<string, unknown>>;
  };
  config.extraResources = [
    { from: deploymentPath, to: 'deployment.yaml' },
    ...(config.extraResources ?? []),
  ];
  writeFileSync(outputPath, stringify(config));
}

export function main(args = process.argv.slice(2), projectDir = process.cwd()): void {
  const { deploymentId, builderArgs } = parsePackArguments(args);
  const selected = selectDeploymentConfig({ deploymentId, projectDir });
  const temporaryDir = mkdtempSync(path.join(os.tmpdir(), 'zerone-electron-pack-'));
  const builderConfigPath = path.join(temporaryDir, 'electron-builder.yml');

  try {
    createBuilderConfig({
      projectDir,
      deploymentPath: selected.sourcePath,
      outputPath: builderConfigPath,
    });
    console.log(`Packaging deployment ${selected.config.id} (${selected.config.name})`);
    run('npm', ['run', 'electron:build'], projectDir);
    run(
      path.join(projectDir, 'node_modules', '.bin', 'electron-builder'),
      [...builderArgs, '--config', builderConfigPath],
      projectDir,
    );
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
